// Folio In-Page Capture Adapters (runs inside user's active tab — zero cookies leave the browser!)
// Covers: Bilibili, YouTube, Reddit, X/Twitter, and General Web Articles.

(async () => {
  const url = location.href
  const host = location.hostname.toLowerCase()

  function cleanText (s) {
    return String(s || '').replace(/\s+/g, ' ').trim()
  }

  function metaContent (sel) {
    const el = document.querySelector(sel)
    return el ? cleanText(el.getAttribute('content') || el.textContent || '') : ''
  }

  // ── Pure-JS MD5 + Bilibili WBI Signer (required by /x/player/wbi/v2) ────
  function md5 (str) {
    const bytes = new TextEncoder().encode(str)
    const n = bytes.length
    const wordCount = (((n + 8) >> 6) + 1) * 16
    const words = new Uint32Array(wordCount)
    for (let i = 0; i < n; i++) words[i >> 2] |= bytes[i] << ((i % 4) * 8)
    words[n >> 2] |= 0x80 << ((n % 4) * 8)
    words[wordCount - 2] = (n * 8) >>> 0
    words[wordCount - 1] = Math.floor((n * 8) / 0x100000000)

    const S = [
      7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
      5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
      6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
    ]
    const K = new Uint32Array(64)
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0

    let a0 = 0x67452301; let b0 = 0xefcdab89; let c0 = 0x98badcfe; let d0 = 0x10325476
    for (let i = 0; i < wordCount; i += 16) {
      let A = a0; let B = b0; let C = c0; let D = d0
      for (let j = 0; j < 64; j++) {
        let F, g
        if (j < 16) { F = (B & C) | (~B & D); g = j }
        else if (j < 32) { F = (D & B) | (~D & C); g = (5 * j + 1) % 16 }
        else if (j < 48) { F = B ^ C ^ D; g = (3 * j + 5) % 16 }
        else { F = C ^ (B | ~D); g = (7 * j) % 16 }
        const tmp = D
        D = C
        C = B
        const sum = (A + F + K[j] + words[i + g]) >>> 0
        B = (B + ((sum << S[j]) | (sum >>> (32 - S[j])))) >>> 0
        A = tmp
      }
      a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0
    }
    return [a0, b0, c0, d0].map(w => {
      let hex = ''
      for (let k = 0; k < 4; k++) hex += ((w >>> (k * 8)) & 0xff).toString(16).padStart(2, '0')
      return hex
    }).join('')
  }

  const MIXIN_KEY_ENC_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
    27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
    37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
    22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52
  ]

  async function getWbiMixinKey () {
    const resp = await fetch('https://api.bilibili.com/x/web-interface/nav', { credentials: 'include' })
    const nav = await resp.json()
    const imgUrl = nav?.data?.wbi_img?.img_url || ''
    const subUrl = nav?.data?.wbi_img?.sub_url || ''
    const imgKey = imgUrl.slice(imgUrl.lastIndexOf('/') + 1, imgUrl.lastIndexOf('.'))
    const subKey = subUrl.slice(subUrl.lastIndexOf('/') + 1, subUrl.lastIndexOf('.'))
    if (!imgKey || !subKey) return ''
    const raw = imgKey + subKey
    return MIXIN_KEY_ENC_TAB.map(i => raw[i] || '').join('').slice(0, 32)
  }

  function signWbiParams (params, mixinKey) {
    const wts = Math.floor(Date.now() / 1000)
    const all = { ...params, wts }
    const query = Object.keys(all).sort().map(k => {
      const v = String(all[k]).replace(/[!'()*]/g, '')
      return `${encodeURIComponent(k)}=${encodeURIComponent(v)}`
    }).join('&')
    const wRid = md5(query + mixinKey)
    return `${query}&w_rid=${wRid}`
  }

  function sortBilibiliUrls (urls) {
    const uniq = [...new Set((urls || []).filter(u => typeof u === 'string' && /^https?:\/\//.test(u)))]
    const score = (u) => {
      const h = u.toLowerCase()
      if (h.includes('mcdn.bilivideo') || h.includes('szbdyd.com') || h.includes('pcdn')) return 2
      if (h.includes('upos-') || h.includes('akamaized.net') || h.includes('bilivideo.com')) return 0
      return 1
    }
    return uniq.sort((a, b) => score(a) - score(b))
  }

  function collectStreamUrls (streamObj) {
    if (!streamObj) return []
    const list = [
      streamObj.baseUrl,
      streamObj.base_url,
      ...(Array.isArray(streamObj.backupUrl) ? streamObj.backupUrl : []),
      ...(Array.isArray(streamObj.backup_url) ? streamObj.backup_url : [])
    ]
    return sortBilibiliUrls(list)
  }

  // ── 1. Bilibili Video Adapter (logged-in WBI-signed metadata + CC/AI subtitles!) ───
  async function captureBilibili () {
    const bvMatch = url.match(/(BV[0-9A-Za-z]+)/)
    const bvid = bvMatch ? bvMatch[1] : ''
    const pParam = Number(new URLSearchParams(location.search).get('p') || 1)
    const warnings = []

    let title = cleanText(document.querySelector('h1.video-title, h1')?.textContent) || document.title.replace(/_哔哩哔哩.*$/, '').trim()
    let author = cleanText(document.querySelector('.up-name, .username')?.textContent) || ''
    let description = cleanText(document.querySelector('.basic-desc-info, .desc-info-text')?.textContent) || ''
    let publishedAt = ''
    let durationMs = 0
    let aid = ''
    let cid = ''
    let upMid = ''
    let tags = [...document.querySelectorAll('.tag-link, .video-tag-container a')].map(a => cleanText(a.textContent)).filter(Boolean).slice(0, 10)
    let segments = []
    let subtitleOrigin = 'automatic'

    if (bvid) {
      try {
        const viewResp = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`, { credentials: 'include' })
        const viewJson = await viewResp.json()
        const viewData = viewJson?.data
        if (viewData) {
          title = viewData.title || title
          author = viewData.owner?.name || author
          upMid = String(viewData.owner?.mid || '')
          description = viewData.desc || description
          if (viewData.pubdate) publishedAt = new Date(viewData.pubdate * 1000).toISOString().slice(0, 10)
          durationMs = (Number(viewData.duration) || 0) * 1000
          aid = String(viewData.aid || '')
          const pageObj = (viewData.pages || [])[pParam - 1] || (viewData.pages || [])[0]
          cid = String(pageObj?.cid || viewData.cid || '')
          if (pageObj?.duration) durationMs = Number(pageObj.duration) * 1000
        }
      } catch {
        warnings.push('B站 view 接口读取失败，已回退 DOM 元数据')
      }

      if (cid) {
        let mixinKey = ''
        try { mixinKey = await getWbiMixinKey() } catch {}

        // ONLY use WBI-signed /x/player/wbi/v2! (Legacy /x/player/v2 truncates 64-bit CIDs > 2^32 and returns wrong videos' subtitles!)
        let subList = []
        let playerCode = null
        if (mixinKey) {
          try {
            const qs = signWbiParams({ bvid, cid }, mixinKey)
            const plResp = await fetch(`https://api.bilibili.com/x/player/wbi/v2?${qs}`, { credentials: 'include' })
            const plJson = await plResp.json()
            playerCode = plJson?.code
            const d = plJson?.data
            // Strict identity verification: bvid and cid MUST match to prevent cross-video subtitle collision
            const bvidOk = !d?.bvid || d.bvid === bvid
            const cidOk = !d?.cid || String(d.cid) === String(cid)
            if (bvidOk && cidOk && Array.isArray(d?.subtitle?.subtitles)) {
              subList = d.subtitle.subtitles
            } else if (!bvidOk || !cidOk) {
              warnings.push(`检测到 B站字幕接口返回不匹配的 cid/bvid，已丢弃防张冠李戴`)
            }
          } catch {}
        }

        const chosen = subList.find(s => /^zh/i.test(s.lan) && !/ai/i.test(s.lan))
          || subList.find(s => /zh/i.test(s.lan))
          || subList[0]

        let pendingSubtitleUrl = ''
        if (chosen?.subtitle_url) {
          subtitleOrigin = /ai/i.test(chosen.lan || '') ? 'automatic' : 'manual'
          const subUrl = chosen.subtitle_url.startsWith('//') ? `https:${chosen.subtitle_url}` : chosen.subtitle_url
          try {
            const subResp = await fetch(subUrl)
            const subJson = await subResp.json()
            segments = (subJson.body || []).map((item, idx) => ({
              id: `T${String(idx + 1).padStart(4, '0')}`,
              startMs: Math.round((Number(item.from) || 0) * 1000),
              endMs: Math.round((Number(item.to) || 0) * 1000),
              text: cleanText(item.content)
            })).filter(s => s.text)
          } catch {
            // Hand off subtitle URL to background service worker (which has host_permissions for *.hdslb.com)
            pendingSubtitleUrl = subUrl
          }
        }

        // Grab ephemeral DASH streams:
        // - audioStreamUrls (lowest bitrate) when subtitles are absent (for cloud audio transcription)
        // - videoStreamUrls (compact <=720p H.264) for FFmpeg high-signal keyframe extraction!
        let audioStreamUrls = []
        let videoStreamUrls = []
        if (mixinKey) {
          try {
            const pqs = signWbiParams({ bvid, cid, fnval: 16, qn: 64 }, mixinKey)
            const playResp = await fetch(`https://api.bilibili.com/x/player/wbi/playurl?${pqs}`, { credentials: 'include' })
            const playJson = await playResp.json()
            const dash = playJson?.data?.dash
            const audios = dash?.audio || []
            if (segments.length === 0 && !pendingSubtitleUrl && audios.length > 0) {
              const sortedAudio = [...audios].sort((a, b) => (a.bandwidth || 0) - (b.bandwidth || 0))
              audioStreamUrls = collectStreamUrls(sortedAudio[0])
            }
            const videos = (dash?.video || []).filter(v => (v.height || 0) <= 720)
            const avcVideos = videos.filter(v => Number(v.codecid) === 7)
            const pool = avcVideos.length > 0 ? avcVideos : videos
            if (pool.length > 0) {
              // Prefer ~480p-720p (id 32 or 64) for sharp readable text/slides while keeping temp download compact
              const sortedVideo = [...pool].sort((a, b) => {
                const rank = (v) => v.height === 720 ? 0 : v.height === 480 ? 1 : v.height === 360 ? 2 : 3
                return rank(a) - rank(b) || (a.bandwidth || 0) - (b.bandwidth || 0)
              })
              videoStreamUrls = collectStreamUrls(sortedVideo[0])
            }
          } catch {}
        }

        if (segments.length === 0 && !pendingSubtitleUrl && audioStreamUrls.length === 0) {
          warnings.push(`B站字幕接口返回 0 条字幕（code=${playerCode}），将由服务端回退获取音频流`)
        } else if (segments.length === 0 && !pendingSubtitleUrl && audioStreamUrls.length > 0) {
          warnings.push('原视频暂无 B站 CC/AI 字幕，已交由服务端多模态音频转写')
        }

        return {
          schemaVersion: 1,
          kind: 'video',
          platform: 'bilibili',
          url,
          externalId: bvid || undefined,
          ...(pendingSubtitleUrl ? { _pendingSubtitleUrl: pendingSubtitleUrl, _subtitleOrigin: subtitleOrigin } : {}),
          metadata: { title, author, publishedAt, description, durationMs, tags },
          video: {
            part: { index: pParam, cid: cid || undefined },
            audioStreamUrl: audioStreamUrls[0] || undefined,
            audioStreamUrls: audioStreamUrls.length ? audioStreamUrls : undefined,
            videoStreamUrls: videoStreamUrls.length ? videoStreamUrls : undefined,
            transcript: segments.length ? { language: 'zh', origin: subtitleOrigin, segments } : undefined
          },
          coverage: {
            transcript: segments.length ? 'complete' : 'missing',
            warnings
          }
        }
      }
    }

    return {
      schemaVersion: 1,
      kind: 'video',
      platform: 'bilibili',
      url,
      externalId: bvid || undefined,
      metadata: { title, author, publishedAt, description, durationMs, tags },
      video: {
        part: { index: pParam, cid: cid || undefined },
        transcript: segments.length ? { language: 'zh', origin: subtitleOrigin, segments } : undefined
      },
      coverage: {
        transcript: segments.length ? 'complete' : 'missing',
        warnings
      }
    }
  }

  function decodeEntities (s) {
    return String(s || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
      .replace(/\s+/g, ' ')
      .trim()
  }

  function parseYouTubeCaptions (raw) {
    const trimmed = String(raw || '').trim()
    if (!trimmed) return []
    if (trimmed.startsWith('{')) {
      try {
        const json3 = JSON.parse(trimmed)
        const segs = []
        let idx = 1
        for (const ev of json3.events || []) {
          const text = cleanText((ev.segs || []).map(s => s.utf8 || '').join(''))
          if (!text) continue
          segs.push({
            id: `T${String(idx++).padStart(4, '0')}`,
            startMs: Number(ev.tStartMs || 0),
            endMs: Number(ev.tStartMs || 0) + Number(ev.dDurationMs || 2000),
            text
          })
        }
        return segs
      } catch {}
    }
    // XML <timedtext format="3"> (<p t="ms" d="ms"><s>...</s></p>) or legacy (<text start="sec" dur="sec">)
    const segs = []
    let idx = 1
    for (const m of trimmed.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p>/gi)) {
      const attrs = m[1]
      const t = Number(attrs.match(/\bt="(\d+)"/)?.[1] || 0)
      const d = Number(attrs.match(/\bd="(\d+)"/)?.[1] || 2000)
      const text = decodeEntities(m[2].replace(/<[^>]+>/g, ''))
      if (!text) continue
      segs.push({ id: `T${String(idx++).padStart(4, '0')}`, startMs: t, endMs: t + d, text })
    }
    if (segs.length > 0) return segs
    for (const m of trimmed.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi)) {
      const attrs = m[1]
      const startSec = Number(attrs.match(/\bstart="([\d.]+)"/)?.[1] || 0)
      const durSec = Number(attrs.match(/\bdur="([\d.]+)"/)?.[1] || 2)
      const text = decodeEntities(m[2].replace(/<[^>]+>/g, ''))
      if (!text) continue
      segs.push({
        id: `T${String(idx++).padStart(4, '0')}`,
        startMs: Math.round(startSec * 1000),
        endMs: Math.round((startSec + durSec) * 1000),
        text
      })
    }
    return segs
  }

  // ── 2. YouTube Video Adapter ────────────────────────────────────────────
  async function captureYouTube () {
    const vid = new URLSearchParams(location.search).get('v') || (location.pathname.match(/\/shorts\/([A-Za-z0-9_-]{6,})/)?.[1] || '')
    let title = cleanText(document.querySelector('h1.ytd-watch-metadata yt-formatted-string, h1.title')?.textContent) || document.title.replace(/ - YouTube$/, '')
    let author = cleanText(document.querySelector('#owner #channel-name a, ytd-channel-name a')?.textContent) || ''
    let publishedAt = metaContent('meta[itemprop="datePublished"]').slice(0, 10)
    let description = metaContent('meta[name="description"]')
    let durationMs = 0
    const warnings = []
    let segments = []
    let subtitleOrigin = 'automatic'

    try {
      // Avoid stale SPA <script> tags by fetching the fresh watch HTML for this videoId when needed
      let html = ''
      if (vid) {
        const wResp = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(vid)}`, { credentials: 'include' })
        if (wResp.ok) html = await wResp.text()
      }
      const key = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1]
      let tracks = []

      if (vid && key) {
        const pResp = await fetch(`https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(key)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            videoId: vid,
            context: { client: { clientName: 'WEB', clientVersion: '2.20260101.00.00', hl: 'zh-CN' } }
          })
        })
        if (pResp.ok) {
          const pJson = await pResp.json()
          const vd = pJson?.videoDetails || {}
          if (vd.title) title = vd.title
          if (vd.author) author = vd.author
          if (vd.shortDescription) description = vd.shortDescription
          if (vd.lengthSeconds) durationMs = Number(vd.lengthSeconds) * 1000
          const pub = pJson?.microformat?.playerMicroformatRenderer?.publishDate || pJson?.microformat?.playerMicroformatRenderer?.uploadDate
          if (pub) publishedAt = String(pub).slice(0, 10)
          tracks = pJson?.captions?.playerCaptionsTracklistRenderer?.captionTracks || []
        }
      }

      // Fallback: extract captionTracks directly from watch HTML
      if (tracks.length === 0 && html) {
        const m = html.match(/"captionTracks":(\[[\s\S]*?\])/)
        if (m) {
          try { tracks = JSON.parse(m[1]) } catch {}
        }
      }

      const track = tracks.find(t => /^zh/i.test(t.languageCode) && t.kind !== 'asr')
        || tracks.find(t => /^zh/i.test(t.languageCode))
        || tracks.find(t => /^en/i.test(t.languageCode) && t.kind !== 'asr')
        || tracks.find(t => /^en/i.test(t.languageCode))
        || tracks[0]

      if (track?.baseUrl) {
        subtitleOrigin = track.kind === 'asr' ? 'automatic' : 'manual'
        const cleanBase = track.baseUrl.replace(/([?&])fmt=[^&]+/g, '$1').replace(/[?&]$/, '')
        const sep = cleanBase.includes('?') ? '&' : '?'
        const resp = await fetch(`${cleanBase}${sep}fmt=json3`)
        if (resp.ok) {
          segments = parseYouTubeCaptions(await resp.text())
        }
      }
    } catch {
      warnings.push('YouTube 页面字幕直取失败，将由服务端自动兜底')
    }

    return {
      schemaVersion: 1,
      kind: 'video',
      platform: 'youtube',
      url,
      externalId: vid || undefined,
      metadata: { title, author, publishedAt, description, durationMs },
      video: {
        transcript: segments.length ? { language: 'auto', origin: subtitleOrigin, segments } : undefined
      },
      coverage: { transcript: segments.length ? 'complete' : 'missing', warnings }
    }
  }

  // ── 3. Reddit Discussion Adapter (Rendered DOM Comment Tree) ────────────
  function captureReddit () {
    const subMatch = url.match(/\/r\/([^/]+)/i)
    const subreddit = subMatch ? `r/${subMatch[1]}` : 'Reddit'
    const postEl = document.querySelector('shreddit-post')
    const title = cleanText(postEl?.getAttribute('post-title') || document.querySelector('h1')?.textContent) || document.title
    const opAuthor = cleanText(postEl?.getAttribute('author') || '')
    const opScore = Number(postEl?.getAttribute('score') || 0)
    const commentCount = Number(postEl?.getAttribute('comment-count') || 0)
    const publishedAt = (postEl?.getAttribute('created-timestamp') || '').slice(0, 10)
    const opBody = cleanText(document.querySelector('[slot="text-body"], [data-test-id="post-content"]')?.textContent || '')

    const posts = [{
      id: 'OP',
      role: 'main',
      author: opAuthor || 'OP',
      score: opScore,
      text: `${title}\n\n${opBody}`.trim(),
      permalink: url
    }]

    const shredditComments = [...document.querySelectorAll('shreddit-comment')]
    for (const c of shredditComments.slice(0, 90)) {
      const cid = c.getAttribute('thingid') || `C${posts.length}`
      const parentId = c.getAttribute('parentid') || 'OP'
      const author = c.getAttribute('author') || 'redditor'
      const score = Number(c.getAttribute('score') || 0)
      const permalink = c.getAttribute('permalink') ? `https://www.reddit.com${c.getAttribute('permalink')}` : url
      const bodyNode = c.querySelector('[slot="comment"]')
      const text = cleanText(bodyNode?.textContent || '')
      if (!text || text === '[deleted]' || text === '[removed]') continue
      posts.push({ id: cid, role: 'reply', parentId, author, score, text, permalink })
    }

    return {
      schemaVersion: 1,
      kind: 'discussion',
      platform: 'reddit',
      url,
      metadata: { title, author: subreddit, subreddit, publishedAt, score: opScore, commentCount: commentCount || Math.max(0, posts.length - 1) },
      posts,
      coverage: { comments: posts.length > 1 ? 'sampled' : 'missing', warnings: [] }
    }
  }

  // ── 4. X / Twitter Thread & Long-form X Article Adapter ─────────────────
  function captureX () {
    const statusMatch = url.match(/\/status\/(\d+)/)
    const externalId = statusMatch ? statusMatch[1] : undefined
    const handleFromUrl = url.match(/(?:x\.com|twitter\.com)\/([A-Za-z0-9_]+)\/status\//i)?.[1]
    const fallbackAuthor = handleFromUrl ? `@${handleFromUrl}` : 'X'
    const timeElGlobal = document.querySelector('article[data-testid="tweet"] time, time[datetime]')
    const globalDate = (timeElGlobal?.getAttribute('datetime') || '').slice(0, 10)

    // 4a. Check for Long-form X Article (Notes / twitterArticleReadView / longformRichTextComponent)
    const articleRoot = document.querySelector('[data-testid="twitterArticleReadView"], [data-testid="twitterArticleRichTextView"], [data-testid="longformRichTextComponent"]')
    if (articleRoot) {
      const articleTitle = cleanText(
        document.querySelector('[data-testid="twitter-article-title"]')?.textContent ||
        articleRoot.querySelector('h1')?.textContent ||
        document.title.replace(/\s*\/\s*X$/, '')
      )
      const blocks = []
      let idx = 1
      const nodes = articleRoot.querySelectorAll('h1, h2, h3, blockquote, pre, li, [data-block="true"], .public-DraftStyleDefault-block, p')
      const seen = new Set()
      for (const el of nodes) {
        // Avoid duplicating parent + child block wrappers
        if (el.querySelector('[data-block="true"], .public-DraftStyleDefault-block')) continue
        const text = cleanText(el.textContent)
        if (!text || text.length < 4 || seen.has(text)) continue
        seen.add(text)
        const tag = el.tagName.toLowerCase()
        blocks.push({
          id: `P${String(idx++).padStart(3, '0')}`,
          type: tag.startsWith('h') ? 'heading' : tag === 'blockquote' ? 'quote' : tag === 'pre' ? 'code' : 'paragraph',
          text
        })
      }
      if (blocks.length >= 2) {
        return {
          schemaVersion: 1,
          kind: 'article',
          platform: 'x',
          url,
          externalId,
          metadata: {
            title: articleTitle || document.title.replace(/\s*\/\s*X$/, ''),
            author: fallbackAuthor,
            siteName: 'X Article',
            publishedAt: globalDate
          },
          blocks,
          coverage: { body: 'complete', warnings: [] }
        }
      }
    }

    // 4b. Standard X Thread / Tweet
    const tweets = [...document.querySelectorAll('article[data-testid="tweet"]')]
    const posts = []
    let mainAuthor = ''
    let publishedAt = globalDate

    tweets.slice(0, 40).forEach((art, idx) => {
      const text = cleanText(art.querySelector('[data-testid="tweetText"]')?.textContent || '')
      if (!text) return
      const handleLink = [...art.querySelectorAll('a[href^="/"]')].find(a => /^\/[A-Za-z0-9_]+$/.test(a.getAttribute('href') || ''))
      const author = handleLink ? `@${handleLink.getAttribute('href').slice(1)}` : fallbackAuthor
      const timeEl = art.querySelector('time')
      const ts = timeEl?.getAttribute('datetime') || ''
      const permalink = timeEl?.closest('a')?.href || url
      if (idx === 0) {
        mainAuthor = author
        publishedAt = ts.slice(0, 10) || publishedAt
      }
      const role = idx === 0 ? 'main' : (author === mainAuthor ? 'thread' : 'reply')
      posts.push({ id: `TW${idx + 1}`, role, author, text, publishedAt: ts.slice(0, 10), permalink })
    })

    return {
      schemaVersion: 1,
      kind: 'thread',
      platform: 'x',
      url,
      externalId,
      metadata: {
        title: posts[0]?.text?.slice(0, 72) || document.title.replace(/\s*\/\s*X$/, ''),
        author: mainAuthor || fallbackAuthor,
        publishedAt
      },
      posts,
      coverage: { body: posts.length ? 'complete' : 'missing', warnings: [] }
    }
  }

  // ── 5. General Web Article Adapter ──────────────────────────────────────
  function captureArticle () {
    const title = metaContent('meta[property="og:title"]') || cleanText(document.querySelector('h1')?.textContent) || document.title
    const author = metaContent('meta[name="author"]') || metaContent('meta[property="article:author"]') || host
    const siteName = metaContent('meta[property="og:site_name"]') || host
    const publishedAt = (metaContent('meta[property="article:published_time"]') || document.querySelector('time')?.getAttribute('datetime') || '').slice(0, 10)

    const root = document.querySelector('article, main, [role="main"]') || document.body
    const blocks = []
    let idx = 1
    for (const el of root.querySelectorAll('h1, h2, h3, h4, p, blockquote, pre, li')) {
      if (el.closest('nav, header, footer, aside')) continue
      const text = cleanText(el.textContent)
      const tag = el.tagName.toLowerCase()
      if (text.length < 18 && !tag.startsWith('h')) continue
      blocks.push({
        id: `P${String(idx++).padStart(3, '0')}`,
        type: tag.startsWith('h') ? 'heading' : tag === 'blockquote' ? 'quote' : tag === 'pre' ? 'code' : 'paragraph',
        text
      })
      if (blocks.length >= 260) break
    }

    return {
      schemaVersion: 1,
      kind: 'article',
      platform: 'web',
      url,
      metadata: { title, author, siteName, publishedAt },
      blocks,
      coverage: { body: blocks.length >= 3 ? 'complete' : 'partial', warnings: [] }
    }
  }

  if (host.includes('bilibili.com')) return captureBilibili()
  if (host.includes('youtube.com') || host.includes('youtu.be')) return captureYouTube()
  if (host.includes('reddit.com')) return captureReddit()
  if (host === 'x.com' || host.endsWith('.x.com') || host.includes('twitter.com')) return captureX()
  return captureArticle()
})()
