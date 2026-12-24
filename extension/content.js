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

  // ── 1. Bilibili Video Adapter (logged-in metadata + CC/AI subtitles!) ───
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
    let cid = ''
    let tags = [...document.querySelectorAll('.tag-link, .video-tag-container a')].map(a => cleanText(a.textContent)).filter(Boolean).slice(0, 10)
    let segments = []
    let subtitleOrigin = 'automatic'

    if (bvid) {
      try {
        const viewResp = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`, { credentials: 'include' })
        const viewData = (await viewResp.json())?.data
        if (viewData) {
          title = viewData.title || title
          author = viewData.owner?.name || author
          description = viewData.desc || description
          if (viewData.pubdate) publishedAt = new Date(viewData.pubdate * 1000).toISOString().slice(0, 10)
          durationMs = (Number(viewData.duration) || 0) * 1000
          const pageObj = (viewData.pages || [])[pParam - 1] || (viewData.pages || [])[0]
          cid = String(pageObj?.cid || viewData.cid || '')
          if (pageObj?.duration) durationMs = Number(pageObj.duration) * 1000
        }
      } catch {
        warnings.push('B站 view 接口读取失败，已回退 DOM 元数据')
      }

      if (cid) {
        try {
          const plResp = await fetch(`https://api.bilibili.com/x/player/wbi/v2?bvid=${bvid}&cid=${cid}`, { credentials: 'include' })
          const plData = (await plResp.json())?.data
          const subList = plData?.subtitle?.subtitles || []
          const chosen = subList.find(s => /^zh/i.test(s.lan)) || subList.find(s => /^ai-zh/i.test(s.lan)) || subList[0]
          if (chosen?.subtitle_url) {
            subtitleOrigin = /ai/i.test(chosen.lan || '') ? 'automatic' : 'manual'
            const subUrl = chosen.subtitle_url.startsWith('//') ? `https:${chosen.subtitle_url}` : chosen.subtitle_url
            const subResp = await fetch(subUrl)
            const subJson = await subResp.json()
            segments = (subJson.body || []).map((item, idx) => ({
              id: `T${String(idx + 1).padStart(4, '0')}`,
              startMs: Math.round((Number(item.from) || 0) * 1000),
              endMs: Math.round((Number(item.to) || 0) * 1000),
              text: cleanText(item.content)
            })).filter(s => s.text)
          }
        } catch {
          warnings.push('浏览器登录态字幕接口未返回轨道，将由服务端兜底')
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

  // ── 2. YouTube Video Adapter ────────────────────────────────────────────
  async function captureYouTube () {
    const vid = new URLSearchParams(location.search).get('v') || ''
    const title = cleanText(document.querySelector('h1.ytd-watch-metadata yt-formatted-string, h1.title')?.textContent) || document.title.replace(/ - YouTube$/, '')
    const author = cleanText(document.querySelector('#owner #channel-name a, ytd-channel-name a')?.textContent) || ''
    const publishedAt = metaContent('meta[itemprop="datePublished"]').slice(0, 10)
    const description = metaContent('meta[name="description"]')
    const warnings = []
    let segments = []

    try {
      const scripts = [...document.querySelectorAll('script')].map(s => s.textContent || '')
      const hit = scripts.find(t => t.includes('"captionTracks"'))
      if (hit) {
        const m = hit.match(/"captionTracks":(\[[\s\S]*?\])/)
        if (m) {
          const tracks = JSON.parse(m[1])
          const track = tracks.find(t => /^zh/i.test(t.languageCode)) || tracks.find(t => /^en/i.test(t.languageCode)) || tracks[0]
          if (track?.baseUrl) {
            const resp = await fetch(`${track.baseUrl}&fmt=json3`)
            const json3 = await resp.json()
            let idx = 1
            for (const ev of json3.events || []) {
              const text = cleanText((ev.segs || []).map(s => s.utf8 || '').join(''))
              if (!text) continue
              segments.push({
                id: `T${String(idx++).padStart(4, '0')}`,
                startMs: Number(ev.tStartMs || 0),
                endMs: Number(ev.tStartMs || 0) + Number(ev.dDurationMs || 2000),
                text
              })
            }
          }
        }
      }
    } catch {
      warnings.push('YouTube 页面字幕直取失败，将由服务端 yt-dlp 兜底')
    }

    return {
      schemaVersion: 1,
      kind: 'video',
      platform: 'youtube',
      url,
      externalId: vid || undefined,
      metadata: { title, author, publishedAt, description },
      video: {
        transcript: segments.length ? { language: 'auto', origin: 'automatic', segments } : undefined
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

  // ── 4. X / Twitter Thread Adapter ───────────────────────────────────────
  function captureX () {
    const tweets = [...document.querySelectorAll('article[data-testid="tweet"]')]
    const posts = []
    let mainAuthor = ''
    let publishedAt = ''

    tweets.slice(0, 40).forEach((art, idx) => {
      const text = cleanText(art.querySelector('[data-testid="tweetText"]')?.textContent || '')
      if (!text) return
      const handleLink = [...art.querySelectorAll('a[href^="/"]')].find(a => /^\/[A-Za-z0-9_]+$/.test(a.getAttribute('href') || ''))
      const author = handleLink ? `@${handleLink.getAttribute('href').slice(1)}` : 'unknown'
      const timeEl = art.querySelector('time')
      const ts = timeEl?.getAttribute('datetime') || ''
      const permalink = timeEl?.closest('a')?.href || url
      if (idx === 0) {
        mainAuthor = author
        publishedAt = ts.slice(0, 10)
      }
      const role = idx === 0 ? 'main' : (author === mainAuthor ? 'thread' : 'reply')
      posts.push({ id: `TW${idx + 1}`, role, author, text, publishedAt: ts.slice(0, 10), permalink })
    })

    return {
      schemaVersion: 1,
      kind: 'thread',
      platform: 'x',
      url,
      metadata: {
        title: posts[0]?.text?.slice(0, 72) || document.title,
        author: mainAuthor || 'X',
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
