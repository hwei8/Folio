// Unified CapturePayload & Typed Card Contracts for Folio
// Single source of truth for Video, Reddit Discussion, X Thread, and Web Article.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const SUPPORTED_KINDS = ['video', 'discussion', 'thread', 'article']
export const SUPPORTED_PLATFORMS = ['bilibili', 'youtube', 'reddit', 'x', 'web']

export function sha256Hex (text, len = 12) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, len)
}

export function formatDuration (sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
}

export function detectPlatformAndKind (url, explicitKind, explicitPlatform) {
  const u = String(url || '').trim()
  let platform = SUPPORTED_PLATFORMS.includes(explicitPlatform) ? explicitPlatform : 'web'
  let kind = SUPPORTED_KINDS.includes(explicitKind) ? explicitKind : ''

  if (!explicitPlatform) {
    if (/bilibili\.com|b23\.tv/i.test(u)) platform = 'bilibili'
    else if (/youtube\.com|youtu\.be/i.test(u)) platform = 'youtube'
    else if (/reddit\.com|redd\.it/i.test(u)) platform = 'reddit'
    else if (/(?:^https?:\/\/)?(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\//i.test(u)) platform = 'x'
    else platform = 'web'
  }
  if (!kind) {
    if (platform === 'bilibili' || platform === 'youtube') kind = 'video'
    else if (platform === 'reddit') kind = 'discussion'
    else if (platform === 'x') kind = 'thread'
    else kind = 'article'
  }
  return { platform, kind }
}

export function canonicalizeUrl (url, platform) {
  try {
    const parsed = new URL(url)
    if (platform === 'bilibili') {
      const m = parsed.pathname.match(/(BV[0-9A-Za-z]+)/)
      const p = parsed.searchParams.get('p')
      if (m) return p && p !== '1' ? `https://www.bilibili.com/video/${m[1]}/?p=${p}` : `https://www.bilibili.com/video/${m[1]}/`
    }
    if (platform === 'youtube') {
      const v = parsed.searchParams.get('v') || (parsed.hostname === 'youtu.be' ? parsed.pathname.slice(1) : '')
      if (v) return `https://www.youtube.com/watch?v=${v}`
    }
    // Strip tracking params
    for (const k of [...parsed.searchParams.keys()]) {
      if (/^(utm_|spm_id_from|vd_source|from|si|s|t|fbclid|gclid)$/i.test(k)) parsed.searchParams.delete(k)
    }
    return parsed.toString()
  } catch {
    return String(url || '').trim()
  }
}

export function deriveSourceId (payload) {
  const { platform } = detectPlatformAndKind(payload.url, payload.kind, payload.platform)
  const url = String(payload.canonicalUrl || payload.url || '')

  if (platform === 'bilibili') {
    const m = url.match(/(BV[0-9A-Za-z]+)/)
    const bv = payload.externalId || (m ? m[1] : sha256Hex(url))
    const partIdx = payload.video?.part?.index
    const cid = payload.video?.part?.cid
    if (partIdx && partIdx > 1 && cid) return `bilibili-${bv}-cid${cid}`
    return `bilibili-${bv}`
  }
  if (platform === 'youtube') {
    const m = url.match(/(?:v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{6,})/)
    const yt = payload.externalId || (m ? m[1] : sha256Hex(url))
    return `youtube-${yt}`
  }
  if (platform === 'reddit') {
    const m = url.match(/\/comments\/([a-z0-9]+)/i)
    const rid = payload.externalId || (m ? m[1] : sha256Hex(url))
    return `reddit-${rid}`
  }
  if (platform === 'x') {
    const m = url.match(/\/status\/(\d+)/)
    const xid = payload.externalId || (m ? m[1] : sha256Hex(url))
    return `x-${xid}`
  }
  return `web-${sha256Hex(canonicalizeUrl(url, 'web'), 12)}`
}

export function normalizeCapturePayload (raw) {
  if (!raw || typeof raw !== 'object' || !raw.url) {
    throw new Error('CapturePayload requires a valid "url"')
  }
  const { platform, kind } = detectPlatformAndKind(raw.url, raw.kind, raw.platform)
  const canonicalUrl = canonicalizeUrl(raw.canonicalUrl || raw.url, platform)
  const payload = {
    schemaVersion: 1,
    captureId: String(raw.captureId || crypto.randomUUID()),
    capturedAt: raw.capturedAt || new Date().toISOString(),
    kind,
    platform,
    url: String(raw.url).trim(),
    canonicalUrl,
    externalId: raw.externalId ? String(raw.externalId) : undefined,
    pinTopic: raw.pinTopic ? String(raw.pinTopic).trim() : '',
    metadata: {
      title: raw.metadata?.title ? String(raw.metadata.title).trim() : '',
      author: raw.metadata?.author ? String(raw.metadata.author).trim() : '',
      publishedAt: raw.metadata?.publishedAt ? String(raw.metadata.publishedAt).trim() : '',
      description: raw.metadata?.description ? String(raw.metadata.description).trim() : '',
      language: raw.metadata?.language || '',
      durationMs: Number(raw.metadata?.durationMs || 0) || 0,
      tags: Array.isArray(raw.metadata?.tags) ? raw.metadata.tags.map(String).slice(0, 12) : [],
      subreddit: raw.metadata?.subreddit ? String(raw.metadata.subreddit) : '',
      siteName: raw.metadata?.siteName ? String(raw.metadata.siteName) : '',
      score: Number(raw.metadata?.score || 0) || 0,
      commentCount: Number(raw.metadata?.commentCount || 0) || 0
    },
    video: raw.video || null,
    blocks: Array.isArray(raw.blocks) ? raw.blocks : [],
    posts: Array.isArray(raw.posts) ? raw.posts : [],
    assets: Array.isArray(raw.assets) ? raw.assets : [],
    coverage: {
      transcript: raw.coverage?.transcript || (raw.video?.transcript?.segments?.length ? 'complete' : 'missing'),
      body: raw.coverage?.body || (raw.blocks?.length ? 'complete' : 'missing'),
      comments: raw.coverage?.comments || (raw.posts?.length > 1 ? 'sampled' : 'missing'),
      warnings: Array.isArray(raw.coverage?.warnings) ? raw.coverage.warnings.map(String) : []
    }
  }
  payload.sourceId = deriveSourceId(payload)
  return payload
}

function yamlStr (v) {
  return JSON.stringify(String(v ?? '').replace(/\r?\n/g, ' ').trim())
}

export function timestampHref (url, sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0))
  if (!url) return ''
  if (url.includes('bilibili.com')) return `${url}${url.includes('?') ? '&' : '?'}t=${s}`
  if (url.includes('youtube.com')) return `${url}${url.includes('?') ? '&' : '?'}t=${s}s`
  return url
}

// Deterministic Markdown export from canonical structured Card JSON (zero drift, locale-aware!)
export function renderCardToMarkdown (card) {
  const isEn = card.outputLanguage === 'en'
  const L = isEn
    ? {
        source: 'Source', author: 'Author', date: 'Date', duration: 'Duration', originalTitle: 'Original Title',
        dataNotice: 'Data Notice', takeaways: 'Key Takeaways', guide: 'Overview Guide',
        dataPoints: 'Key Data & Benchmarks', metric: 'Metric / Item', value: 'Value', context: 'Context', time: 'Time',
        timeline: 'Timeline', qa: 'Q&A Highlights', limits: 'Scope & Limitations',
        opQ: 'Original Post', stancePrefix: 'Stance: ', weight: pct => ` (Upvote weight ${pct}%)`,
        counter: 'Strongest Counterpoint', practical: 'Actionable Takeaways', openQ: 'Open Questions',
        chain: 'Argument Chain', step: n => `Step ${n}`, tweetRefs: r => ` (Tweets #${r.join(', #')})`,
        selfRep: 'Self-Reported Claims', selfRepTag: '[Self-reported] ', replies: 'Notable Replies & Corrections',
        replyDefault: 'Note', resources: 'Mentioned Resources', supports: 'Supporting Points',
        quotes: 'Key Quotes', data: 'Key Data', asOf: 'As Of', stance: 'Author Stance & Disclosures',
        origPrefix: 'Original: '
      }
    : {
        source: '来源', author: '作者', date: '日期', duration: '时长', originalTitle: '原标题',
        dataNotice: '数据提示', takeaways: '核心要点速览', guide: '全片深度导读',
        dataPoints: '关键实验与数据速览', metric: '指标/项目', value: '数值/结论', context: '语境', time: '时点',
        timeline: '时间轴导航', qa: '课程问答精选（Q&A）', limits: '边界与局限',
        opQ: '主贴问题', stancePrefix: '阵营：', weight: pct => `（高赞权重 ${pct}%）`,
        counter: '最强反方', practical: '可执行实操', openQ: '未解问题',
        chain: '论证链', step: n => `步骤 ${n}`, tweetRefs: r => `（推文 #${r.join(', #')}）`,
        selfRep: '待验证的作者自述', selfRepTag: '[作者自述] ', replies: '高价值回复与纠错',
        replyDefault: '补充', resources: '提及资源', supports: '核心支撑',
        quotes: '原文金句', data: '关键数据', asOf: '时点', stance: '作者立场与利益相关',
        origPrefix: '原文：'
      }

  const published = (card.published || 'unknown').slice(0, 10)
  const lines = [
    '---',
    `id: ${yamlStr(card.id)}`,
    'schemaVersion: 2',
    `kind: ${yamlStr(card.kind)}`,
    `platform: ${yamlStr(card.platform)}`,
    `title: ${yamlStr(card.title)}`,
    card.originalTitle && card.originalTitle !== card.title ? `originalTitle: ${yamlStr(card.originalTitle)}` : null,
    card.outputLanguage ? `outputLanguage: ${yamlStr(card.outputLanguage)}` : null,
    `author: ${yamlStr(card.author || 'Unknown')}`,
    `published: ${yamlStr(published)}`,
    card.duration ? `duration: ${yamlStr(card.duration)}` : null,
    `url: ${yamlStr(card.url)}`,
    `quality: ${yamlStr(card.quality || 'complete')}`,
    `capturedAt: ${yamlStr(card.capturedAt || new Date().toISOString())}`,
    `evidence: ${yamlStr(`../evidence/${card.id}.json`)}`,
    `tags: [${(card.tags || []).map(yamlStr).join(', ')}]`,
    '---',
    '',
    `# ${card.title}`,
    card.originalTitle && card.originalTitle !== card.title ? `\n*${L.originalTitle}：${card.originalTitle}*` : null,
    '',
    `- **${L.source}**：[${card.platform}](${card.url}) | **${L.author}**：${card.author || 'Unknown'} | **${L.date}**：${published}${card.duration ? ` | **${L.duration}**：${card.duration}` : ''}`,
    ''
  ].filter(v => v !== null)

  if (card.warnings?.length) {
    lines.push(`> ⚠️ **${L.dataNotice}**：${card.warnings.join('；')}`, '')
  }

  const tldr = card.tldr || card.verdict?.text || card.thesis?.text || card.thesis || ''
  if (tldr) {
    lines.push(`> **TL;DR**：${tldr}`, '')
  }

  if (card.kind === 'video') {
    if (card.takeaways?.length) {
      lines.push(`## ${L.takeaways}`, '')
      for (const tk of card.takeaways) {
        const text = typeof tk === 'string' ? tk : tk.text
        if (text) lines.push(`- ${text}`)
      }
      lines.push('')
    }
    if (card.guide) {
      lines.push(`## ${L.guide}`, '', card.guide, '')
    }
    if (card.data_points?.length) {
      lines.push(`## ${L.dataPoints}`, '', `| ${L.metric} | ${L.value} | ${L.context} | ${L.time} |`, '|---|---|---|---|')
      for (const d of card.data_points) {
        const ts = d.t != null ? `[${formatDuration(d.t)}](${timestampHref(card.url, d.t)})` : '—'
        lines.push(`| ${d.metric || ''} | ${d.value || ''} | ${d.context || ''} | ${ts} |`)
      }
      lines.push('')
    }
    if (card.timeline?.length) {
      lines.push(`## ${L.timeline}`, '')
      for (const t of card.timeline) {
        const ts = formatDuration(t.t || 0)
        lines.push(`- [${ts}](${timestampHref(card.url, t.t)}) **${t.title}**${t.gist ? ` — ${t.gist}` : ''}`)
      }
      lines.push('')
    }
    const framesById = new Map((card.frames || []).map(f => [f.id, f]))
    for (const sec of card.sections || []) {
      const ts = sec.t_start != null ? ` [${formatDuration(sec.t_start)}](${timestampHref(card.url, sec.t_start)})` : ''
      lines.push(`## ${sec.heading}${ts}`, '', sec.prose, '')
      for (const fid of sec.frames || []) {
        const f = framesById.get(fid)
        if (f?.assetPath) {
          lines.push(`![${f.caption || fid}](../${f.assetPath})`, `*${formatDuration(f.t)} — ${f.caption || ''}*`, '')
        }
      }
    }
    if (card.qa?.length) {
      lines.push(`## ${L.qa}`, '')
      for (const item of card.qa) {
        const ts = item.t != null ? ` [${formatDuration(item.t)}](${timestampHref(card.url, item.t)})` : ''
        lines.push(`### Q：${item.q}${ts}`, '', item.a, '')
      }
    }
    if (card.limits) lines.push(`## ${L.limits}`, '', card.limits, '')
  } else if (card.kind === 'discussion') {
    if (card.op?.summary) {
      lines.push(`## ${L.opQ}`, '', card.op.summary)
      if (card.op.quoteTranslation) {
        lines.push('', `> ${card.op.quoteTranslation}`, `> *${L.origPrefix}"${card.op.quote}"*`)
      } else if (card.op.quote) {
        lines.push('', `> "${card.op.quote}"`)
      }
      lines.push('')
    }
    for (const st of card.stances || []) {
      const wt = st.weightPct != null ? L.weight(st.weightPct) : ''
      lines.push(`## ${L.stancePrefix}${st.label}${wt}`, '', st.argument, '')
      for (const ev of st.evidence || []) {
        if (ev.translation) {
          lines.push(`> ${ev.translation}\n> *${L.origPrefix}"${ev.quote}"* — ${ev.author || ev.c}`, '')
        } else {
          lines.push(`> "${ev.quote}" — ${ev.author || ev.c}`, '')
        }
      }
    }
    if (card.strongest_counter?.why) {
      lines.push(`## ${L.counter}`, '', card.strongest_counter.why, '')
    }
    if (card.practical?.length) {
      lines.push(`## ${L.practical}`, '')
      for (const p of card.practical) lines.push(`- ${p.text}`)
      lines.push('')
    }
    if (card.open_questions?.length) {
      lines.push(`## ${L.openQ}`, '')
      for (const q of card.open_questions) lines.push(`- ${q}`)
      lines.push('')
    }
  } else if (card.kind === 'thread') {
    lines.push(`## ${L.chain}`, '')
    ;(card.chain || []).forEach((step, idx) => {
      const refs = step.refs?.length ? L.tweetRefs(step.refs) : ''
      lines.push(`### ${idx + 1}. ${step.heading || L.step(idx + 1)}${refs}`, '', step.prose, '')
    })
    if (card.self_reported?.length) {
      lines.push(`## ${L.selfRep}`, '')
      for (const sr of card.self_reported) lines.push(`- ${L.selfRepTag}${sr.text}`)
      lines.push('')
    }
    if (card.replies?.length) {
      lines.push(`## ${L.replies}`, '')
      for (const rep of card.replies) lines.push(`- **[${rep.kind || L.replyDefault}]** ${rep.text}`)
      lines.push('')
    }
    if (card.resources?.length) {
      lines.push(`## ${L.resources}`, '')
      for (const r of card.resources) lines.push(`- [${r.title || r.url}](${r.url})`)
      lines.push('')
    }
  } else {
    // article
    if (card.thesis?.supports?.length) {
      lines.push(`## ${L.supports}`, '')
      for (const s of card.thesis.supports) lines.push(`- ${s}`)
      lines.push('')
    }
    for (const sec of card.sections || []) {
      lines.push(`## ${sec.heading}`, '', sec.prose, '')
    }
    if (card.quotes?.length) {
      lines.push(`## ${L.quotes}`, '')
      for (const q of card.quotes) {
        if (q.translation) {
          lines.push(`> ${q.translation}\n> *${L.origPrefix}"${q.text}"*`, '')
        } else {
          lines.push(`> "${q.text}"`, '')
        }
      }
    }
    if (card.data?.length) {
      lines.push(`## ${L.data}`, '', `| ${L.value} | ${L.context} | ${L.asOf} |`, '|---|---|---|')
      for (const d of card.data) lines.push(`| ${d.value} | ${d.context} | ${d.as_of || '—'} |`)
      lines.push('')
    }
    if (card.stance) lines.push(`## ${L.stance}`, '', card.stance, '')
  }

  return lines.join('\n')
}

// Parse YAML frontmatter safely
export function parseFrontmatter (raw) {
  const m = String(raw || '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!m) return { meta: {}, body: String(raw || '') }
  const meta = {}
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/)
    if (!kv) continue
    const val = kv[2].trim()
    try { meta[kv[1]] = JSON.parse(val) } catch { meta[kv[1]] = val.replace(/^["']|["']$/g, '') }
  }
  return { meta, body: raw.slice(m[0].length).trim() }
}

// Load a unified Card view from either new cards/<id>.json OR legacy sources/<id>.md (zero migration friction!)
export function loadUnifiedCard (wikiDir, id, topicsMap = new Map()) {
  const jsonPath = path.join(wikiDir, 'cards', `${id}.json`)
  const mdPath = path.join(wikiDir, 'sources', `${id}.md`)
  const evPath = path.join(wikiDir, 'evidence', `${id}.json`)
  const hasEvidence = fs.existsSync(evPath)
  const topics = topicsMap.get(id) || []

  if (fs.existsSync(jsonPath)) {
    const card = JSON.parse(fs.readFileSync(jsonPath, 'utf8'))
    const markdown = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, 'utf8') : renderCardToMarkdown(card)
    return {
      ...card,
      schemaVersion: card.schemaVersion || 2,
      hasEvidence,
      topics,
      markdown
    }
  }

  if (!fs.existsSync(mdPath)) return null
  const raw = fs.readFileSync(mdPath, 'utf8')
  const { meta, body } = parseFrontmatter(raw)
  const platform = meta.platform || (id.startsWith('bilibili-') ? 'bilibili' : id.startsWith('youtube-') ? 'youtube' : id.startsWith('reddit-') ? 'reddit' : id.startsWith('x-') ? 'x' : 'web')
  const kind = meta.kind || (platform === 'bilibili' || platform === 'youtube' ? 'video' : platform === 'reddit' ? 'discussion' : platform === 'x' ? 'thread' : 'article')

  const tldrMatch = body.match(/^>\s*\*\*TL;DR\*\*[：:]\s*(.+)$/m) || body.match(/^>\s*\*\*摘要[：:]?\*\*\s*(.+)$/m)
  const timeline = []
  const timelineSection = body.match(/##\s*时间轴导航\s*\n([\s\S]*?)(?=\n##\s|$)/)
  if (timelineSection) {
    for (const line of timelineSection[1].split('\n')) {
      const tm = line.match(/^-\s*\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]\([^)]*\)\s*\*\*([^*]+)\*\*(?:\s*[—-]\s*(.*))?/)
      if (tm) {
        const sec = tm[3] !== undefined ? Number(tm[1]) * 3600 + Number(tm[2]) * 60 + Number(tm[3]) : Number(tm[1]) * 60 + Number(tm[2])
        timeline.push({ t: sec, title: tm[4].trim(), gist: (tm[5] || '').trim() })
      }
    }
  }

  const proseMatch = body.match(/##\s*精炼正文\s*\n([\s\S]*)$/)
  const proseMarkdown = proseMatch ? proseMatch[1].trim() : body.replace(/^#\s+[^\n]+\n+/, '').trim()

  return {
    id,
    schemaVersion: 1,
    hasEvidence,
    kind,
    platform,
    title: meta.title || id,
    author: meta.author || 'Unknown',
    published: meta.published || 'unknown',
    duration: meta.duration || '',
    url: meta.url || '',
    quality: meta.quality || 'complete',
    tags: Array.isArray(meta.tags) ? meta.tags : [],
    tldr: tldrMatch ? tldrMatch[1].trim() : '',
    timeline,
    proseMarkdown,
    topics,
    markdown: raw
  }
}

export function loadManifestTopicsMap (wikiDir) {
  const manifestPath = path.join(wikiDir, 'wiki-manifest.json')
  const sourceToTopics = new Map()
  let manifest = { schemaVersion: 3, topics: [] }
  if (fs.existsSync(manifestPath)) {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    for (const t of manifest.topics || []) {
      const members = [...new Set([...(t.sourceIds || []), ...(t.unadoptedSources || []).map(u => u.id)])]
      for (const sid of members) {
        if (!sourceToTopics.has(sid)) sourceToTopics.set(sid, [])
        sourceToTopics.get(sid).push(t.slug)
      }
    }
  }
  return { manifest, sourceToTopics }
}
