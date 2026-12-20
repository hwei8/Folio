/* eslint-disable no-undef */
// Bilibili-Evolved 自定义组件：B站信息流降噪（旧闻标红 + 硬规则 + 本地 AI 批量筛卡）
// 安装方式：启动本地 server.mjs 后，在 Bilibili-Evolved 设置 → 功能库 → 链接添加：
//   http://127.0.0.1:3789/bili-denoiser.js

exports.component = (() => {
  'use strict'

  const defineComponentMetadata =
    typeof coreApis !== 'undefined' && coreApis.componentApis && coreApis.componentApis.define
      ? coreApis.componentApis.define.defineComponentMetadata
      : m => m

  const tags =
    typeof componentsTags !== 'undefined'
      ? [componentsTags.utils, componentsTags.feeds].filter(Boolean)
      : []

  const STYLE_ID = 'bili-denoiser-styles'
  const PILL_ID = 'bili-denoiser-pill'
  const LOCAL_CACHE_KEY = 'bili_denoiser_cache_v2'
  const MAX_LOCAL_CACHE = 1500

  let runtime = null
  let lastContext = null

  // ── 日期解析（0ms 本地硬规则核心）────────────────────────────────────────
  function parseBiliDate (rawText, now = new Date()) {
    if (!rawText) return null
    const text = String(rawText).replace(/[·•\s]+/g, ' ').trim()
    if (!text) return null

    if (/刚刚|秒前|分钟前|小时前/.test(text)) {
      return { ageDays: 0, display: text }
    }
    if (/昨天/.test(text)) {
      return { ageDays: 1, display: '昨天' }
    }
    if (/前天/.test(text)) {
      return { ageDays: 2, display: '前天' }
    }
    const daysMatch = text.match(/(\d+)\s*天前/)
    if (daysMatch) {
      const d = Number(daysMatch[1])
      return { ageDays: d, display: `${d}天前` }
    }

    const nowMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate())

    // YYYY-MM-DD / YYYY/MM/DD / YYYY年M月D日
    const fullMatch = text.match(/(20\d{2})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})/)
    if (fullMatch) {
      const y = Number(fullMatch[1])
      const m = Number(fullMatch[2])
      const d = Number(fullMatch[3])
      const dt = new Date(y, m - 1, d)
      if (!Number.isNaN(dt.getTime())) {
        const ageDays = Math.max(0, Math.floor((nowMidnight - dt) / 86400000))
        return { ageDays, display: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` }
      }
    }

    // MM-DD / M月D日（无年份，默认今年；若比今天晚超过 2 天则算去年）
    const mdMatch = text.match(/(?:^|\s)(\d{1,2})\s*[-/月]\s*(\d{1,2})(?:日|$|\s)/)
    if (mdMatch) {
      const m = Number(mdMatch[1])
      const d = Number(mdMatch[2])
      if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        let y = now.getFullYear()
        let dt = new Date(y, m - 1, d)
        if (dt - nowMidnight > 2 * 86400000) {
          y -= 1
          dt = new Date(y, m - 1, d)
        }
        const ageDays = Math.max(0, Math.floor((nowMidnight - dt) / 86400000))
        return { ageDays, display: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` }
      }
    }

    return null
  }

  function formatAgeLabel (ageDays) {
    if (ageDays >= 365) {
      const years = Math.floor(ageDays / 365)
      return `${years}年前旧闻`
    }
    if (ageDays >= 30) {
      const months = Math.floor(ageDays / 30)
      return `${months}个月前`
    }
    return `${ageDays}天前`
  }

  function parseList (str) {
    return String(str || '')
      .split(/[\n,，;；]+/)
      .map(s => s.trim())
      .filter(Boolean)
  }

  function extractBvid (href) {
    const m = String(href || '').match(/\/video\/(BV[0-9A-Za-z]+)/)
    return m ? m[1] : ''
  }

  function extractJsonObject (text) {
    const trimmed = String(text || '').trim()
    try { return JSON.parse(trimmed) } catch {}
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
    if (fenced) {
      try { return JSON.parse(fenced[1].trim()) } catch {}
    }
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1))
    }
    throw new Error('LLM returned non-JSON payload')
  }

  function buildDirectPrompt (cards, rules) {
    const today = new Date().toISOString().slice(0, 10)
    const items = cards.map((c, idx) => ({
      i: idx,
      bvid: c.bvid,
      title: String(c.title || '').slice(0, 120),
      author: String(c.author || '').slice(0, 40),
      date: c.dateText || '',
      ageDays: typeof c.ageDays === 'number' ? c.ageDays : null,
      duration: c.duration || '',
      views: c.views || ''
    }))
    return {
      system: [
        `你是用户的 B站 信息流降噪助手（今天日期 ${today}）。`,
        '请逐条判断输入视频卡片是否属于明显噪声，严格输出 JSON 对象：',
        '{"verdicts":[{"bvid":"BV...","action":"keep|dim|hide","tag":"2-5字标签","reason":"<=14字极简理由"}]}',
        '',
        '默认原则（非常重要）：',
        '- 绝大多数正常视频（正常科普、游戏、科技评测、生活、影评、商业分析、正常提问式标题）一律判 keep！宁可漏掉不要误杀。',
        '- 只有明显属于以下噪声时才判 dim 或 hide：',
        rules || '1) 营销诈骗/割韭菜/荐股带单/引流卖课（hide）；2) 极端震惊体/纯情绪宣泄/制造焦虑/阵营引战（dim/hide）；3) 把旧闻包装成突发/最新消息（结合ageDays，dim）；4) 明显AI洗稿/毫无信息量的水贴搬运（dim）。',
        '',
        'action 含义：',
        '- keep：正常展示；仅对特别硬核/一手实测/深度分析的视频，tag 填"干货"或"深度"；普通正常视频 tag 必须填空字符串 ""。',
        '- dim：明显标题党/情绪贴/水视频/旧闻翻炒，半透明降噪（tag 写具体类别如"标题党""情绪贴""旧闻""水视频"，不要写泛泛的"噪声"）。',
        '- hide：明显诈骗/荐股割韭菜/极端垃圾引流。',
        '只输出合法 JSON，不要 markdown 代码块或额外解释。'
      ].join('\n'),
      user: JSON.stringify({ cards: items })
    }
  }

  // ── 浏览器侧轻量缓存 ──────────────────────────────────────────────────────
  function loadLocalCache () {
    try {
      return JSON.parse(localStorage.getItem(LOCAL_CACHE_KEY) || '{}') || {}
    } catch {
      return {}
    }
  }

  function saveLocalCache (cache) {
    try {
      const keys = Object.keys(cache)
      if (keys.length > MAX_LOCAL_CACHE) {
        keys
          .sort((a, b) => (cache[a].ts || 0) - (cache[b].ts || 0))
          .slice(0, keys.length - MAX_LOCAL_CACHE)
          .forEach(k => delete cache[k])
      }
      localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(cache))
    } catch {}
  }

  // ── 样式注入（全部使用封面浮层定位，零布局偏移，不挤压标题）──────────────
  const CSS_TEXT = `
    .bdn-card-dim .bili-video-card__image img,
    .bdn-card-dim .bili-video-card__image picture,
    .bdn-card-dim .pic-box img,
    .bdn-card-dim .bili-dyn-card-video__cover img {
      opacity: 0.26 !important;
      filter: grayscale(0.9) !important;
      transition: opacity 0.18s ease, filter 0.18s ease !important;
    }
    .bdn-card-dim .bili-video-card__info,
    .bdn-card-dim .info {
      opacity: 0.58 !important;
      transition: opacity 0.18s ease !important;
    }
    .bdn-card-dim:hover .bili-video-card__image img,
    .bdn-card-dim:hover .bili-video-card__image picture,
    .bdn-card-dim:hover .pic-box img,
    .bdn-card-dim:hover .bili-dyn-card-video__cover img,
    body.bdn-reveal-all .bdn-card-dim .bili-video-card__image img,
    body.bdn-reveal-all .bdn-card-dim .bili-video-card__image picture,
    body.bdn-reveal-all .bdn-card-dim .pic-box img,
    body.bdn-reveal-all .bdn-card-dim .bili-dyn-card-video__cover img {
      opacity: 1 !important;
      filter: none !important;
    }
    .bdn-card-dim:hover .bili-video-card__info,
    .bdn-card-dim:hover .info,
    body.bdn-reveal-all .bdn-card-dim .bili-video-card__info,
    body.bdn-reveal-all .bdn-card-dim .info {
      opacity: 1 !important;
    }
    .bdn-card-hide {
      display: none !important;
    }
    body.bdn-reveal-all .bdn-card-hide {
      display: revert !important;
      outline: 1px dashed #ef4444 !important;
    }
    .bdn-overlay {
      position: absolute !important;
      top: 6px !important;
      left: 6px !important;
      right: 6px !important;
      z-index: 25 !important;
      display: flex !important;
      flex-direction: column !important;
      align-items: flex-start !important;
      gap: 4px !important;
      pointer-events: none !important;
    }
    .bdn-chip {
      display: inline-flex !important;
      align-items: center !important;
      gap: 5px !important;
      max-width: 100% !important;
      padding: 2px 7px !important;
      border-radius: 5px !important;
      font-size: 11px !important;
      font-weight: 600 !important;
      line-height: 1.45 !important;
      color: #fff !important;
      box-sizing: border-box !important;
      box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35) !important;
      backdrop-filter: blur(6px) !important;
      pointer-events: auto !important;
    }
    .bdn-chip-text {
      overflow: hidden !important;
      text-overflow: ellipsis !important;
      white-space: nowrap !important;
      min-width: 0 !important;
    }
    .bdn-chip-ancient {
      background: rgba(220, 38, 38, 0.92) !important;
    }
    .bdn-chip-stale {
      background: rgba(217, 119, 6, 0.88) !important;
    }
    .bdn-chip-noise {
      background: rgba(24, 24, 27, 0.84) !important;
      border: 1px solid rgba(248, 113, 113, 0.65) !important;
      color: #fecaca !important;
    }
    .bdn-chip-good {
      background: rgba(5, 150, 105, 0.86) !important;
      color: #ecfdf5 !important;
    }
    .bdn-chip-actions {
      display: inline-flex !important;
      gap: 3px !important;
      flex-shrink: 0 !important;
    }
    .bdn-btn {
      cursor: pointer !important;
      border: 1px solid rgba(255, 255, 255, 0.45) !important;
      background: rgba(255, 255, 255, 0.12) !important;
      color: #fff !important;
      border-radius: 4px !important;
      padding: 0 5px !important;
      font-size: 10px !important;
      line-height: 1.45 !important;
    }
    .bdn-btn:hover {
      background: rgba(255, 255, 255, 0.28) !important;
    }
    #${PILL_ID} {
      position: fixed !important;
      right: 16px !important;
      bottom: 16px !important;
      z-index: 9999 !important;
      display: flex !important;
      align-items: center !important;
      gap: 8px !important;
      padding: 6px 12px !important;
      border-radius: 999px !important;
      background: rgba(24, 24, 27, 0.86) !important;
      color: #f4f4f5 !important;
      font-size: 12px !important;
      font-family: system-ui, -apple-system, sans-serif !important;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25) !important;
      backdrop-filter: blur(8px) !important;
      user-select: none !important;
    }
    #${PILL_ID} button {
      cursor: pointer !important;
      border: 1px solid rgba(255, 255, 255, 0.24) !important;
      background: rgba(255, 255, 255, 0.08) !important;
      color: #fff !important;
      border-radius: 999px !important;
      padding: 2px 8px !important;
      font-size: 11px !important;
    }
    #${PILL_ID} button:hover {
      background: rgba(255, 255, 255, 0.2) !important;
    }
  `

  function injectStyles () {
    if (document.getElementById(STYLE_ID)) return
    const el = document.createElement('style')
    el.id = STYLE_ID
    el.textContent = CSS_TEXT
    document.head.appendChild(el)
  }

  function removeStyles () {
    const el = document.getElementById(STYLE_ID)
    if (el) el.remove()
  }

  // ── 卡片提取器（适配首页推荐 / 搜索 / 动态 / 视频页右侧推荐）────────────
  function findCardDescriptors () {
    const seenEl = new Set()
    const list = []

    const pushCard = (el, wrapper, coverEl, footerEl, data) => {
      if (!el || seenEl.has(el) || !data.bvid || !data.title) return
      seenEl.add(el)
      list.push({ el, wrapper: wrapper || el, coverEl, footerEl: footerEl || el, ...data })
    }

    // 1. 首页 & 搜索页 .bili-video-card
    document.querySelectorAll('.bili-video-card').forEach(card => {
      if (card.querySelector('.bili-video-card__skeleton')) return
      const link = card.querySelector('a[href*="/video/BV"]')
      const bvid = extractBvid(link && link.getAttribute('href'))
      if (!bvid) return
      const titleEl = card.querySelector('.bili-video-card__info--tit a, .bili-video-card__info--tit')
      const title = ((titleEl && (titleEl.getAttribute('title') || titleEl.textContent)) || '').trim()
      const authorEl = card.querySelector('.bili-video-card__info--author')
      const author = (authorEl && authorEl.textContent || '').trim()
      const dateEl = card.querySelector('.bili-video-card__info--date')
      const dateText = (dateEl && dateEl.textContent || '').replace(/^[·•\s]+/, '').trim()
      const durEl = card.querySelector('.bili-video-card__stats__duration')
      const duration = (durEl && durEl.textContent || '').trim()
      const statsEls = card.querySelectorAll('.bili-video-card__stats--text')
      const views = (statsEls[0] && statsEls[0].textContent || '').trim()
      const wrapper = card.closest('.feed-card') || card.closest('.bili-video-card__wrap')?.parentElement || card
      const coverEl = card.querySelector('.bili-video-card__image, .bili-video-card__image--wrap')
      const footerEl = card.querySelector('.bili-video-card__info--right, .bili-video-card__info') || card
      pushCard(card, wrapper, coverEl, footerEl, {
        bvid, title, author, dateText, duration, views, pageType: location.hostname.includes('search') ? 'search' : 'home'
      })
    })

    // 2. 动态流 t.bilibili.com
    document.querySelectorAll('.bili-dyn-list__item').forEach(item => {
      const link = item.querySelector('a[href*="/video/BV"]')
      const bvid = extractBvid(link && link.getAttribute('href'))
      if (!bvid) return
      const titleEl = item.querySelector('.bili-dyn-card-video__title, .bili-rich-text__content')
      const title = (titleEl && titleEl.textContent || '').trim()
      const authorEl = item.querySelector('.bili-dyn-title__text')
      const author = (authorEl && authorEl.textContent || '').trim()
      const dateEl = item.querySelector('.bili-dyn-time')
      const dateText = (dateEl && dateEl.textContent || '').trim()
      const coverEl = item.querySelector('.bili-dyn-card-video__cover')
      const footerEl = item.querySelector('.bili-dyn-card-video__body, .bili-dyn-item__body') || item
      pushCard(item, item, coverEl, footerEl, {
        bvid, title, author, dateText, duration: '', views: '', pageType: 'dynamic'
      })
    })

    // 3. 视频播放页右侧推荐 .video-page-card-small
    document.querySelectorAll('.video-page-card-small').forEach(card => {
      const link = card.querySelector('a[href*="/video/BV"]')
      const bvid = extractBvid(link && link.getAttribute('href'))
      if (!bvid) return
      const titleEl = card.querySelector('.title')
      const title = ((titleEl && (titleEl.getAttribute('title') || titleEl.textContent)) || '').trim()
      const authorEl = card.querySelector('.upname .name, .upname')
      const author = (authorEl && authorEl.textContent || '').trim()
      const durEl = card.querySelector('.duration')
      const duration = (durEl && durEl.textContent || '').trim()
      const coverEl = card.querySelector('.pic-box')
      const footerEl = card.querySelector('.info') || card
      pushCard(card, card, coverEl, footerEl, {
        bvid, title, author, dateText: '', duration, views: '', pageType: 'related'
      })
    })

    return list
  }

  // ── 主运行时 ──────────────────────────────────────────────────────────────
  function createRuntime (settings, apis) {
    const localCache = loadLocalCache()
    const inFlight = new Set()
    const stats = { stale: 0, hardBlocked: 0, aiFiltered: 0, aiStatus: '就绪' }
    const cardState = new WeakMap()
    let revealAll = false
    let observer = null
    let scanTimer = null
    let destroyed = false

    const opts = () => settings.options || {}

    async function monkeyJson (method, url, body, extraHeaders = {}) {
      const headers = { 'Content-Type': 'application/json', ...extraHeaders }
      const monkey = apis && apis.ajax && apis.ajax.monkey
      if (monkey) {
        const raw = await monkey({
          method,
          url,
          headers,
          data: body ? JSON.stringify(body) : undefined,
          timeout: 30000
        })
        return typeof raw === 'string' ? JSON.parse(raw) : raw
      }
      const res = await fetch(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json()
    }

    function updatePill () {
      if (destroyed) return
      let pill = document.getElementById(PILL_ID)
      if (!pill) {
        pill = document.createElement('div')
        pill.id = PILL_ID
        pill.innerHTML = `
          <span class="bdn-pill-text"></span>
          <button type="button" data-act="toggle">透视全部</button>
          <button type="button" data-act="rescan">重扫</button>
        `
        pill.querySelector('[data-act="toggle"]').addEventListener('click', () => {
          revealAll = !revealAll
          document.body.classList.toggle('bdn-reveal-all', revealAll)
          pill.querySelector('[data-act="toggle"]').textContent = revealAll ? '恢复降噪' : '透视全部'
        })
        pill.querySelector('[data-act="rescan"]').addEventListener('click', () => {
          scan(true)
        })
        document.body.appendChild(pill)
      }
      const textEl = pill.querySelector('.bdn-pill-text')
      const total = stats.stale + stats.hardBlocked + stats.aiFiltered
      textEl.textContent = `🧹 降噪 ${total}（旧闻 ${stats.stale} · 规则 ${stats.hardBlocked} · AI ${stats.aiFiltered}）· ${stats.aiStatus}`
    }

    function clearCardUi (desc) {
      desc.wrapper.classList.remove('bdn-card-dim', 'bdn-card-hide')
      desc.el.classList.remove('bdn-card-dim', 'bdn-card-hide')
      desc.el.querySelectorAll('.bdn-overlay').forEach(n => n.remove())
    }

    function ensureOverlay (desc) {
      const host = desc.coverEl || desc.el
      let overlay = host.querySelector(':scope > .bdn-overlay')
      if (!overlay) {
        const pos = getComputedStyle(host).position
        if (pos === 'static') host.style.position = 'relative'
        overlay = document.createElement('div')
        overlay.className = 'bdn-overlay'
        host.appendChild(overlay)
      }
      return overlay
    }

    function stampDateRibbon (desc, parsed, ancientDays) {
      if (!parsed) return
      const overlay = ensureOverlay(desc)
      overlay.querySelectorAll('[data-bdn-kind="date"]').forEach(n => n.remove())
      const chip = document.createElement('div')
      const isAncient = parsed.ageDays >= ancientDays
      chip.dataset.bdnKind = 'date'
      chip.className = `bdn-chip ${isAncient ? 'bdn-chip-ancient' : 'bdn-chip-stale'}`
      const text = document.createElement('span')
      text.className = 'bdn-chip-text'
      text.textContent = isAncient
        ? `⚠️ ${formatAgeLabel(parsed.ageDays)} · ${parsed.display}`
        : `旧 · ${formatAgeLabel(parsed.ageDays)}`
      chip.appendChild(text)
      overlay.prepend(chip)
    }

    function renderBar (desc, { type, text, showUndo, showBlock }) {
      const overlay = ensureOverlay(desc)
      overlay.querySelectorAll('[data-bdn-kind="verdict"]').forEach(n => n.remove())
      const chip = document.createElement('div')
      chip.dataset.bdnKind = 'verdict'
      chip.className = `bdn-chip ${type === 'good' ? 'bdn-chip-good' : 'bdn-chip-noise'}`

      const span = document.createElement('span')
      span.className = 'bdn-chip-text'
      span.textContent = text
      span.title = text
      chip.appendChild(span)

      if (showUndo || (showBlock && desc.author)) {
        const actions = document.createElement('span')
        actions.className = 'bdn-chip-actions'

        if (showUndo) {
          const undoBtn = document.createElement('button')
          undoBtn.type = 'button'
          undoBtn.className = 'bdn-btn'
          undoBtn.textContent = '误判'
          undoBtn.title = '标记为误判并恢复此卡片'
          undoBtn.addEventListener('click', async e => {
            e.preventDefault()
            e.stopPropagation()
            localCache[desc.bvid] = { bvid: desc.bvid, action: 'keep', tag: '人工保留', reason: '用户标记误判', source: 'user', ts: Date.now() }
            saveLocalCache(localCache)
            desc.wrapper.classList.remove('bdn-card-dim', 'bdn-card-hide')
            desc.el.classList.remove('bdn-card-dim', 'bdn-card-hide')
            chip.remove()
            const aiMode = String(opts().aiMode || 'direct')
            const serverUrl = String(opts().serverUrl || '').replace(/\/$/, '')
            if (aiMode === 'server' && serverUrl) {
              monkeyJson('POST', `${serverUrl}/api/feedback`, {
                bvid: desc.bvid,
                title: desc.title,
                author: desc.author,
                action: 'keep'
              }).catch(() => {})
            }
          })
          actions.appendChild(undoBtn)
        }

        if (showBlock && desc.author) {
          const blockBtn = document.createElement('button')
          blockBtn.type = 'button'
          blockBtn.className = 'bdn-btn'
          blockBtn.textContent = '拉黑UP'
          blockBtn.title = `屏蔽 UP主：${desc.author}`
          blockBtn.addEventListener('click', e => {
            e.preventDefault()
            e.stopPropagation()
            const current = parseList(opts().blockedAuthors)
            if (!current.includes(desc.author)) {
              current.push(desc.author)
              settings.options.blockedAuthors = current.join('\n')
            }
            scan(true)
          })
          actions.appendChild(blockBtn)
        }

        chip.appendChild(actions)
      }

      overlay.appendChild(chip)
    }

    function applyFilterClass (desc, action) {
      const mode = opts().filterMode || 'dim'
      desc.wrapper.classList.remove('bdn-card-dim', 'bdn-card-hide')
      desc.el.classList.remove('bdn-card-dim', 'bdn-card-hide')
      if (action === 'hide' && mode === 'hide') {
        desc.wrapper.classList.add('bdn-card-hide')
      } else if (action === 'dim' || action === 'hide') {
        desc.el.classList.add('bdn-card-dim')
      }
    }

    function applyAiVerdict (desc, verdict) {
      if (!verdict || (verdict.source === 'user' && verdict.action === 'keep')) return
      if (verdict.action === 'dim' || verdict.action === 'hide') {
        applyFilterClass(desc, verdict.action)
        const label = [verdict.tag || '降噪', verdict.reason].filter(Boolean).join(' · ')
        renderBar(desc, { type: 'noise', text: `🔇 ${label}`, showUndo: true, showBlock: true })
      } else if (verdict.tag && /干货|深度|一手|实测|教程/.test(verdict.tag)) {
        renderBar(desc, { type: 'good', text: `⭐ ${verdict.tag}`, showUndo: false, showBlock: false })
      }
    }

    async function callDirectLlm (payload, rules) {
      const baseUrl = String(opts().apiBaseUrl || 'https://openrouter.ai/api/v1').replace(/\/$/, '')
      const apiKey = String(opts().apiKey || '').trim()
      const model = String(opts().apiModel || 'google/gemini-2.5-flash-lite').trim()
      if (!apiKey) {
        throw new Error('NO_API_KEY')
      }
      const { system, user } = buildDirectPrompt(payload, rules)
      const data = await monkeyJson(
        'POST',
        `${baseUrl}/chat/completions`,
        {
          model,
          temperature: 0,
          max_tokens: 1800,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user }
          ]
        },
        { Authorization: `Bearer ${apiKey}` }
      )
      const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content
      const parsed = extractJsonObject(content || '')
      const list = Array.isArray(parsed && parsed.verdicts) ? parsed.verdicts : []
      const map = {}
      for (const v of list) {
        if (!v || !v.bvid) continue
        map[String(v.bvid)] = {
          bvid: String(v.bvid),
          action: ['keep', 'dim', 'hide'].includes(v.action) ? v.action : 'keep',
          tag: String(v.tag || '').slice(0, 12),
          reason: String(v.reason || '').slice(0, 32),
          source: 'llm'
        }
      }
      for (const c of payload) {
        if (!map[c.bvid]) map[c.bvid] = { bvid: c.bvid, action: 'keep', tag: '', reason: '', source: 'llm' }
      }
      return map
    }

    async function runAiBatch (pendingDescs) {
      if (pendingDescs.length === 0) return
      const aiMode = String(opts().aiMode || 'direct')
      const serverUrl = String(opts().serverUrl || '').replace(/\/$/, '')

      const payload = pendingDescs.map(d => ({
        bvid: d.bvid,
        title: d.title,
        author: d.author,
        dateText: d.dateText,
        ageDays: d.parsedDate ? d.parsedDate.ageDays : null,
        duration: d.duration,
        views: d.views,
        pageType: d.pageType
      }))

      pendingDescs.forEach(d => inFlight.add(d.bvid))
      stats.aiStatus = `AI筛卡中(${pendingDescs.length})…`
      updatePill()

      try {
        let verdicts = {}
        if (aiMode === 'server' && serverUrl) {
          const res = await monkeyJson('POST', `${serverUrl}/api/filter-cards`, {
            cards: payload,
            rules: String(opts().rules || '')
          })
          verdicts = (res && res.verdicts) || {}
        } else {
          verdicts = await callDirectLlm(payload, String(opts().rules || ''))
        }
        if (destroyed) return
        let newlyFiltered = 0
        for (const d of pendingDescs) {
          const v = verdicts[d.bvid]
          if (v) {
            localCache[d.bvid] = { ...v, ts: Date.now() }
            applyAiVerdict(d, v)
            if (v.action === 'dim' || v.action === 'hide') newlyFiltered++
          }
        }
        saveLocalCache(localCache)
        stats.aiFiltered += newlyFiltered
        stats.aiStatus = 'AI正常'
      } catch (err) {
        if (err && err.message === 'NO_API_KEY') {
          stats.aiStatus = '仅本地规则(未填Key)'
        } else {
          stats.aiStatus = aiMode === 'server' ? '仅本地规则(服务未连)' : '仅本地规则(API异常)'
          console.warn('[bili-denoiser] AI请求失败:', err)
        }
      } finally {
        pendingDescs.forEach(d => inFlight.delete(d.bvid))
        updatePill()
      }
    }

    function scan (forceAll = false) {
      if (destroyed) return
      const staleDays = Number(opts().staleDays ?? 30)
      const ancientDays = Number(opts().ancientDays ?? 365)
      const blockedAuthors = new Set(parseList(opts().blockedAuthors).map(s => s.toLowerCase()))
      const blockedKeywords = parseList(opts().blockedKeywords).map(s => s.toLowerCase())
      const enableAi = opts().enableAi !== false

      const descs = findCardDescriptors()
      if (forceAll) {
        stats.stale = 0
        stats.hardBlocked = 0
        stats.aiFiltered = 0
      }

      const needAi = []

      for (const desc of descs) {
        const prevBvid = cardState.get(desc.el)
        if (!forceAll && prevBvid === desc.bvid) continue
        cardState.set(desc.el, desc.bvid)
        clearCardUi(desc)

        const parsedDate = parseBiliDate(desc.dateText)
        desc.parsedDate = parsedDate

        // 1. 本地硬规则：UP主黑名单
        if (desc.author && blockedAuthors.has(desc.author.toLowerCase())) {
          applyFilterClass(desc, 'hide')
          renderBar(desc, { type: 'noise', text: `🚫 已拉黑UP · ${desc.author}`, showUndo: false, showBlock: false })
          stats.hardBlocked++
          continue
        }

        // 2. 本地硬规则：关键词黑名单
        const lowerTitle = desc.title.toLowerCase()
        const hitKw = blockedKeywords.find(kw => lowerTitle.includes(kw))
        if (hitKw) {
          applyFilterClass(desc, 'dim')
          renderBar(desc, { type: 'noise', text: `🚫 关键词 · ${hitKw}`, showUndo: true, showBlock: true })
          stats.hardBlocked++
          continue
        }

        // 3. 本地硬规则：旧闻日期标红/置灰（专治“两年前旧闻装新新闻”）
        const userKeep = localCache[desc.bvid] && localCache[desc.bvid].source === 'user' && localCache[desc.bvid].action === 'keep'
        if (parsedDate && parsedDate.ageDays >= staleDays) {
          stampDateRibbon(desc, parsedDate, ancientDays)
          if (parsedDate.ageDays >= ancientDays && !userKeep) {
            applyFilterClass(desc, 'dim')
            renderBar(desc, {
              type: 'noise',
              text: `⏰ ${formatAgeLabel(parsedDate.ageDays)} (${parsedDate.display})`,
              showUndo: true,
              showBlock: false
            })
            stats.stale++
            continue
          }
        }

        // 4. AI 批处理层
        if (!enableAi) continue
        const cached = localCache[desc.bvid]
        if (cached) {
          applyAiVerdict(desc, cached)
          if (cached.action === 'dim' || cached.action === 'hide') stats.aiFiltered++
        } else if (!inFlight.has(desc.bvid)) {
          needAi.push(desc)
        }
      }

      updatePill()

      if (enableAi && needAi.length > 0) {
        for (let i = 0; i < needAi.length; i += 20) {
          runAiBatch(needAi.slice(i, i + 20))
        }
      }
    }

    function scheduleScan () {
      if (destroyed) return
      clearTimeout(scanTimer)
      scanTimer = setTimeout(() => scan(false), 550)
    }

    function start () {
      injectStyles()
      scan(true)
      observer = new MutationObserver(scheduleScan)
      observer.observe(document.body, { childList: true, subtree: true })
    }

    function stop () {
      destroyed = true
      clearTimeout(scanTimer)
      if (observer) observer.disconnect()
      document.body.classList.remove('bdn-reveal-all')
      const pill = document.getElementById(PILL_ID)
      if (pill) pill.remove()
      findCardDescriptors().forEach(clearCardUi)
      removeStyles()
    }

    return { start, stop, scan }
  }

  return defineComponentMetadata({
    name: 'biliFeedDenoiser',
    displayName: 'B站信息流降噪',
    tags,
    description: {
      'zh-CN': '信息流降噪：旧闻日期标红（防止两年前旧闻冒充新消息）、一键拉黑UP、本地AI批量折叠标题党/情绪贴/诈骗贴。'
    },
    urlInclude: [
      /^https:\/\/www\.bilibili\.com\/(\?|$)/,
      /^https:\/\/search\.bilibili\.com\//,
      /^https:\/\/t\.bilibili\.com\//,
      /^https:\/\/www\.bilibili\.com\/video\//
    ],
    options: {
      enableAi: {
        defaultValue: true,
        displayName: '启用 AI 批量筛卡'
      },
      aiMode: {
        defaultValue: 'direct',
        displayName: 'AI 调用方式（direct=免后端直连 / server=本地服务）',
        dropdownEnum: ['direct', 'server']
      },
      apiBaseUrl: {
        defaultValue: 'https://openrouter.ai/api/v1',
        displayName: '直连 API Base URL（OpenAI 兼容）'
      },
      apiKey: {
        defaultValue: '',
        displayName: '直连 API Key（填完即用，无需启动任何后端）'
      },
      apiModel: {
        defaultValue: 'google/gemini-2.5-flash-lite',
        displayName: '直连模型名'
      },
      serverUrl: {
        defaultValue: 'http://127.0.0.1:3789',
        displayName: '本地服务地址（仅 aiMode=server 时使用）'
      },
      filterMode: {
        defaultValue: 'dim',
        displayName: '噪声处理方式',
        dropdownEnum: ['dim', 'hide']
      },
      staleDays: {
        defaultValue: 30,
        displayName: '旧闻提示天数',
        slider: { min: 7, max: 180, step: 1 }
      },
      ancientDays: {
        defaultValue: 365,
        displayName: '远古旧闻置灰天数',
        slider: { min: 90, max: 1095, step: 15 }
      },
      rules: {
        defaultValue: '绝大多数正常视频（正常科普、游戏、科技评测、生活、影评、商业分析）一律保留。仅过滤：1) 营销诈骗/割韭菜/荐股带单；2) 极端震惊体/纯情绪宣泄/阵营引战；3) 旧闻包装成最新突发；4) 明显AI洗稿水视频。',
        displayName: 'AI 降噪规则',
        multiline: true
      },
      blockedKeywords: {
        defaultValue: '',
        displayName: '硬屏蔽关键词（换行或逗号分隔）',
        multiline: true
      },
      blockedAuthors: {
        defaultValue: '',
        displayName: '已拉黑 UP 主（换行或逗号分隔）',
        multiline: true
      }
    },
    entry: async ({ settings, coreApis: apis }) => {
      lastContext = { settings, apis }
      if (runtime) runtime.stop()
      runtime = createRuntime(settings, apis)
      runtime.start()
    },
    unload: async () => {
      if (runtime) {
        runtime.stop()
        runtime = null
      }
    },
    reload: async () => {
      if (runtime) {
        runtime.scan(true)
      } else if (lastContext) {
        runtime = createRuntime(lastContext.settings, lastContext.apis)
        runtime.start()
      }
    }
  })
})()
