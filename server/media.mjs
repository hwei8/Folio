// Media, Keyframe & Fallback Fetcher (yt-dlp / FFmpeg WebP / Public HTML Readability-lite)
// Guarantees temporary media (MP4/WAV/candidates) is ALWAYS cleaned up after extraction!

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

async function hasBinary (name) {
  try {
    await execFileAsync('which', [name])
    return true
  } catch {
    return false
  }
}

export async function resolveYtDlpBin () {
  if (await hasBinary('yt-dlp')) return 'yt-dlp'
  const localBin = path.join(os.homedir(), '.local', 'bin', 'yt-dlp')
  if (fs.existsSync(localBin)) return localBin
  return null
}

// ── Public Web Article Fallback (when URL submitted without Chrome extension) ─
export async function fetchWebArticleFallback (url) {
  const parsed = new URL(url)
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`Unsupported protocol: ${parsed.protocol}`)
  }
  if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[::1\])/i.test(parsed.hostname)) {
    throw new Error('Blocked private/local URL for SSRF safety')
  }

  const resp = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml'
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(15000)
  })
  if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching ${url}`)
  const html = await resp.text()

  const titleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<title[^>]*>([^<]+)<\/title>/i)
  const authorMatch = html.match(/<meta[^>]+name=["']author["'][^>]+content=["']([^"']+)["']/i)
  const dateMatch = html.match(/<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/i)
  const siteMatch = html.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)["']/i)

  // Strip scripts, styles, nav, header, footer and extract clean paragraphs
  let cleaned = html
    .replace(/<(script|style|noscript|svg|nav|header|footer|aside)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')

  const articleMatch = cleaned.match(/<article[^>]*>([\s\S]*?)<\/article>/i) ||
    cleaned.match(/<main[^>]*>([\s\S]*?)<\/main>/i)
  if (articleMatch) cleaned = articleMatch[1]

  const blocks = []
  let pIdx = 1
  const blockMatches = cleaned.matchAll(/<(h[1-4]|p|blockquote|pre|li)[^>]*>([\s\S]*?)<\/\1>/gi)
  for (const m of blockMatches) {
    const tag = m[1].toLowerCase()
    const text = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
    if (text.length < 18 && !tag.startsWith('h')) continue
    blocks.push({
      id: `P${String(pIdx++).padStart(3, '0')}`,
      type: tag.startsWith('h') ? 'heading' : tag === 'blockquote' ? 'quote' : tag === 'pre' ? 'code' : 'paragraph',
      text
    })
  }

  return {
    title: titleMatch ? decodeHtmlEntities(titleMatch[1].trim()) : parsed.hostname,
    author: authorMatch ? decodeHtmlEntities(authorMatch[1].trim()) : (siteMatch ? decodeHtmlEntities(siteMatch[1].trim()) : parsed.hostname),
    publishedAt: dateMatch ? dateMatch[1].slice(0, 10) : '',
    siteName: siteMatch ? decodeHtmlEntities(siteMatch[1].trim()) : parsed.hostname,
    blocks
  }
}

function decodeHtmlEntities (s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
}

// ── X / Twitter Fallback via FxTwitter API (supports both standard Tweets & Long-form X Articles!) ─
export async function fetchXFallback (url) {
  const m = String(url || '').match(/(?:x\.com|twitter\.com)\/([A-Za-z0-9_]+)\/status\/(\d+)/i)
  if (!m) return null
  const [, handle, statusId] = m
  const resp = await fetch(`https://api.fxtwitter.com/${encodeURIComponent(handle)}/status/${encodeURIComponent(statusId)}`, {
    headers: { 'User-Agent': 'FolioKnowledgeWorkbench/2.0' },
    signal: AbortSignal.timeout(15000)
  })
  if (!resp.ok) return null
  const data = await resp.json()
  const tweet = data?.tweet
  if (!tweet) return null

  const author = tweet.author?.screen_name ? `@${tweet.author.screen_name}` : `@${handle}`
  const publishedAt = tweet.created_timestamp
    ? new Date(Number(tweet.created_timestamp) * 1000).toISOString().slice(0, 10)
    : (tweet.created_at ? new Date(tweet.created_at).toISOString().slice(0, 10) : '')

  // Case 1: Long-form X Article (Notes / Essay)
  if (tweet.article?.content?.blocks?.length) {
    const rawBlocks = tweet.article.content.blocks
    const blocks = []
    let idx = 1
    for (const b of rawBlocks) {
      const text = String(b.text || '').replace(/\s+/g, ' ').trim()
      if (!text) continue
      const t = String(b.type || '')
      blocks.push({
        id: `P${String(idx++).padStart(3, '0')}`,
        type: t.startsWith('header') ? 'heading' : t === 'blockquote' ? 'quote' : t === 'code-block' ? 'code' : 'paragraph',
        text
      })
    }
    return {
      kind: 'article',
      metadata: {
        title: String(tweet.article.title || tweet.text || `X Article ${statusId}`).trim(),
        author,
        siteName: 'X Article',
        publishedAt
      },
      blocks,
      posts: []
    }
  }

  // Case 2: Standard Tweet (+ optional Quoted Tweet)
  const posts = []
  const mainText = String(tweet.raw_text?.text || tweet.text || '').trim()
  if (mainText) {
    posts.push({ id: 'TW1', role: 'main', author, text: mainText, publishedAt, permalink: tweet.url || url })
  }
  if (tweet.quote?.text) {
    const qAuthor = tweet.quote.author?.screen_name ? `@${tweet.quote.author.screen_name}` : 'quoted'
    posts.push({ id: 'TW2', role: 'reply', author: qAuthor, text: `[引用推文] ${tweet.quote.text}`, publishedAt, permalink: tweet.quote.url || url })
  }
  return {
    kind: 'thread',
    metadata: {
      title: mainText.slice(0, 72) || `X Post ${statusId}`,
      author,
      publishedAt
    },
    blocks: [],
    posts
  }
}

// ── YouTube Innertube Native Fetcher (Metadata + Full Timestamped Captions in ~1.5s) ─
export function parseYouTubeCaptionText (raw) {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return []
  if (trimmed.startsWith('{')) {
    try {
      const data = JSON.parse(trimmed)
      const segs = []
      let idx = 1
      for (const ev of data.events || []) {
        const text = (ev.segs || []).map(s => s.utf8 || '').join('').replace(/\s+/g, ' ').trim()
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

  const decode = (s) => decodeHtmlEntities(String(s || '').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))).replace(/\s+/g, ' ').trim()
  const segs = []
  let idx = 1
  for (const m of trimmed.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p>/gi)) {
    const attrs = m[1]
    const t = Number(attrs.match(/\bt="(\d+)"/)?.[1] || 0)
    const d = Number(attrs.match(/\bd="(\d+)"/)?.[1] || 2000)
    const text = decode(m[2].replace(/<[^>]+>/g, ''))
    if (!text) continue
    segs.push({ id: `T${String(idx++).padStart(4, '0')}`, startMs: t, endMs: t + d, text })
  }
  if (segs.length > 0) return segs

  for (const m of trimmed.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi)) {
    const attrs = m[1]
    const startSec = Number(attrs.match(/\bstart="([\d.]+)"/)?.[1] || 0)
    const durSec = Number(attrs.match(/\bdur="([\d.]+)"/)?.[1] || 2)
    const text = decode(m[2].replace(/<[^>]+>/g, ''))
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

export async function fetchYouTubeInnertube (videoId, { subtitleLanguages = ['zh', 'en', 'ja'] } = {}) {
  if (!videoId) return null
  const htmlResp = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
    headers: {
      'Accept-Language': 'en-US,en;q=0.9',
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36'
    },
    signal: AbortSignal.timeout(20000)
  })
  if (!htmlResp.ok) return null
  const html = await htmlResp.text()
  const key = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1]
  if (!key) return null

  const pResp = await fetch(`https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'com.google.android.youtube/20.10.38 (Linux; U; Android 14)'
    },
    body: JSON.stringify({
      videoId,
      context: { client: { clientName: 'ANDROID', clientVersion: '20.10.38', androidSdkVersion: 34, hl: 'en', gl: 'US' } }
    }),
    signal: AbortSignal.timeout(20000)
  })
  if (!pResp.ok) return null
  const j = await pResp.json()
  const vd = j.videoDetails || {}
  const micro = j.microformat?.playerMicroformatRenderer || {}
  const publishedRaw = micro.publishDate || micro.uploadDate || html.match(/"publishDate":"([^"]+)"/)?.[1] || ''
  const tracks = j.captions?.playerCaptionsTracklistRenderer?.captionTracks || []

  const prefLangs = Array.isArray(subtitleLanguages) && subtitleLanguages.length > 0 ? subtitleLanguages : ['zh', 'en', 'ja']
  let chosen = null
  for (const lang of prefLangs) {
    const prefix = String(lang || '').trim().toLowerCase()
    if (!prefix) continue
    chosen = tracks.find(t => String(t.languageCode || '').toLowerCase().startsWith(prefix) && t.kind !== 'asr')
      || tracks.find(t => String(t.languageCode || '').toLowerCase().startsWith(prefix))
    if (chosen) break
  }
  if (!chosen) chosen = tracks[0]

  let transcriptSegments = []
  if (chosen?.baseUrl) {
    const cleanBase = chosen.baseUrl.replace(/([?&])fmt=[^&]+/g, '$1').replace(/[?&]$/, '')
    const sep = cleanBase.includes('?') ? '&' : '?'
    const capResp = await fetch(`${cleanBase}${sep}fmt=json3`, { signal: AbortSignal.timeout(20000) })
    if (capResp.ok) {
      transcriptSegments = parseYouTubeCaptionText(await capResp.text())
    }
  }

  return {
    metadata: {
      title: vd.title || '',
      author: vd.author || '',
      publishedAt: publishedRaw ? String(publishedRaw).slice(0, 10) : '',
      description: vd.shortDescription || '',
      durationMs: Math.round((Number(vd.lengthSeconds) || 0) * 1000),
      tags: Array.isArray(vd.keywords) ? vd.keywords.slice(0, 12) : []
    },
    transcriptSegments
  }
}

export async function resolveYtDlpVideoStreamUrl (url) {
  const bin = await resolveYtDlpBin()
  if (!bin) return null
  try {
    const { stdout } = await execFileAsync(bin, [
      '--js-runtimes', 'node',
      '--no-warnings',
      '-f', 'bestvideo[vcodec^=avc1][height<=720]/bestvideo[height<=720][ext=mp4]/best[height<=720]',
      '--get-url',
      url
    ], { timeout: 30000 })
    const line = stdout.trim().split(/\r?\n/).find(l => /^https?:\/\//.test(l))
    return line || null
  } catch {
    return null
  }
}

export async function extractKeyframesFromRemoteUrl (streamUrl, outAssetDir, { transcriptSegments = [], durationMs = 0, maxFrames = 12 } = {}) {
  if (!streamUrl || !(await hasBinary('ffmpeg'))) return []
  fs.mkdirSync(outAssetDir, { recursive: true })

  const anchorTimestamps = new Set()
  for (const seg of transcriptSegments) {
    if (ANCHOR_PATTERN.test(seg.text || '')) {
      anchorTimestamps.add(Math.round((seg.startMs || 0) / 1000) + 2)
    }
  }

  const maxSegSec = transcriptSegments.length
    ? Math.max(...transcriptSegments.map(s => Math.round((s.endMs || s.startMs || 0) / 1000)))
    : 0
  const totalDur = Math.max(durationMs > 0 ? durationMs / 1000 : 0, maxSegSec, 60)

  const startPad = Math.min(20, Math.floor(totalDur * 0.03))
  const endPad = Math.max(startPad + 15, Math.floor(totalDur * 0.95))
  const span = Math.max(15, endPad - startPad)
  const bucketSize = span / maxFrames

  const picked = []
  for (let i = 0; i < maxFrames; i++) {
    const lo = startPad + i * bucketSize
    const hi = startPad + (i + 1) * bucketSize
    const mid = Math.round((lo + hi) / 2)
    const anchorsInBucket = [...anchorTimestamps].filter(t => t >= lo && t < hi).sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid))
    const chosen = anchorsInBucket[0] ?? mid
    if (picked.length === 0 || Math.abs(chosen - picked[picked.length - 1]) >= 10) {
      picked.push(Math.round(chosen))
    }
  }

  // Extract frames over HTTP Range seek in parallel batches of 4 (zero full-video download!)
  return extractKeyframesAtTimestamps(streamUrl, picked, outAssetDir, { isRemote: true })
}

export async function extractKeyframesAtTimestamps (source, timestamps, outAssetDir, { isRemote = false, maxFrames = 22 } = {}) {
  if (!source || !(await hasBinary('ffmpeg'))) return []
  if (!isRemote && !fs.existsSync(source)) return []
  fs.mkdirSync(outAssetDir, { recursive: true })

  // Deduplicate & enforce >=8s spacing so we don't grab duplicate copies of the exact same slide
  const sorted = [...new Set((timestamps || []).map(t => Math.max(2, Math.round(Number(t) || 0))))].sort((a, b) => a - b)
  const picked = []
  for (const t of sorted) {
    if (picked.length === 0 || t - picked[picked.length - 1] >= 8) picked.push(t)
    if (picked.length >= maxFrames) break
  }

  const frames = []
  const batchSize = isRemote ? 4 : 3
  for (let i = 0; i < picked.length; i += batchSize) {
    const batch = picked.slice(i, i + batchSize)
    const settled = await Promise.all(batch.map(async (sec, offset) => {
      const fid = `F${String(i + offset + 1).padStart(4, '0')}`
      const outFile = path.join(outAssetDir, `${fid}.webp`)
      try {
        await execFileAsync('ffmpeg', [
          '-loglevel', 'error',
          '-ss', String(sec),
          '-i', source,
          '-frames:v', '1',
          '-vf', 'scale=min(1600\\,iw):-2',
          '-c:v', 'libwebp',
          '-quality', '82',
          '-y', outFile
        ], { timeout: isRemote ? 25000 : 20000 })
        if (fs.existsSync(outFile) && fs.statSync(outFile).size > 512) {
          return { id: fid, t: sec, filePath: outFile, bytes: fs.statSync(outFile).size }
        }
      } catch {
        // Ignore single frame seek error
      }
      return null
    }))
    for (const f of settled) {
      if (f) frames.push(f)
    }
  }
  return frames
}

// ── yt-dlp Fallback (Metadata + Subtitles + Optional Temp Video for Keyframes) ─
function buildYtDlpSubLangs (subtitleLanguages = ['zh', 'en', 'ja']) {
  const out = []
  for (const raw of (Array.isArray(subtitleLanguages) && subtitleLanguages.length ? subtitleLanguages : ['zh', 'en', 'ja'])) {
    const code = String(raw || '').trim().toLowerCase()
    if (!code) continue
    if (code === 'zh') out.push('zh-Hans', 'zh-CN', 'zh', 'ai-zh')
    else if (code === 'en') out.push('en', 'en-US')
    else out.push(code)
  }
  return [...new Set(out)].join(',') || 'zh-Hans,zh-CN,zh,ai-zh,en,en-US'
}

export async function fetchVideoViaYtDlp (url, jobCacheDir, { needSubtitles = true, needVideo = false, subtitleLanguages = ['zh', 'en', 'ja'] } = {}) {
  const bin = await resolveYtDlpBin()
  if (!bin) {
    return { available: false, warning: '服务端未安装 yt-dlp，需通过 Chrome 扩展捕获字幕与元数据' }
  }
  fs.mkdirSync(jobCacheDir, { recursive: true })

  // 1. Fetch metadata JSON
  const { stdout } = await execFileAsync(bin, ['--js-runtimes', 'node', '--dump-single-json', '--no-warnings', url], {
    maxBuffer: 20 * 1024 * 1024,
    timeout: 60000
  })
  const info = JSON.parse(stdout)
  const result = {
    available: true,
    metadata: {
      title: info.title || '',
      author: info.uploader || info.channel || '',
      publishedAt: info.upload_date && /^\d{8}$/.test(info.upload_date)
        ? `${info.upload_date.slice(0, 4)}-${info.upload_date.slice(4, 6)}-${info.upload_date.slice(6, 8)}`
        : '',
      description: info.description || '',
      durationMs: Math.round((Number(info.duration) || 0) * 1000),
      tags: Array.isArray(info.tags) ? info.tags.slice(0, 12) : []
    },
    transcriptSegments: [],
    videoPath: null
  }

  // 2. Fetch subtitles if needed
  if (needSubtitles) {
    try {
      await execFileAsync(bin, [
        '--js-runtimes', 'node',
        '--skip-download', '--write-subs', '--write-auto-subs',
        '--sub-langs', buildYtDlpSubLangs(subtitleLanguages),
        '--sub-format', 'json3/srt/vtt',
        '-o', path.join(jobCacheDir, 'sub.%(ext)s'),
        url
      ], { timeout: 60000 })
      const subFile = fs.readdirSync(jobCacheDir).find(f => /\.(json3|vtt|srt|srv3|xml)$/i.test(f))
      if (subFile) {
        result.transcriptSegments = parseSubtitleFile(path.join(jobCacheDir, subFile))
      }
    } catch {
      // Subtitles unavailable; caller handles fallback or needs_capture
    }
  }

  // 3. Optionally download capped <=720p H.264 stream purely for keyframe extraction (deleted immediately after!)
  if (needVideo) {
    const outTpl = path.join(jobCacheDir, 'temp_video.%(ext)s')
    await execFileAsync(bin, [
      '--js-runtimes', 'node',
      '-f', 'bestvideo[vcodec^=avc1][height<=720][filesize<160M]/bestvideo[vcodec^=avc1][height<=480]/bestvideo[height<=480][ext=mp4]/best[height<=720]',
      '--no-playlist',
      '-o', outTpl,
      url
    ], { timeout: 180000 })
    const vFile = fs.readdirSync(jobCacheDir).find(f => f.startsWith('temp_video.'))
    if (vFile) result.videoPath = path.join(jobCacheDir, vFile)
  }

  return result
}

function parseSubtitleFile (filePath) {
  const raw = fs.readFileSync(filePath, 'utf8')
  if (filePath.endsWith('.json3')) {
    const data = JSON.parse(raw)
    const segs = []
    let idx = 1
    for (const ev of data.events || []) {
      const text = (ev.segs || []).map(s => s.utf8 || '').join('').replace(/\s+/g, ' ').trim()
      if (!text) continue
      segs.push({
        id: `T${String(idx++).padStart(4, '0')}`,
        startMs: Number(ev.tStartMs || 0),
        endMs: Number(ev.tStartMs || 0) + Number(ev.dDurationMs || 2000),
        text
      })
    }
    return segs
  }
  // Basic VTT / SRT parser
  const segs = []
  const blocks = raw.split(/\r?\n\r?\n/)
  let idx = 1
  for (const b of blocks) {
    const m = b.match(/(\d{1,2}:)?(\d{2}):(\d{2})[.,](\d{3})\s*-->\s*(\d{1,2}:)?(\d{2}):(\d{2})[.,](\d{3})/)
    if (!m) continue
    const toMs = (h, min, sec, ms) => ((Number((h || '0').replace(':', '')) * 3600) + Number(min) * 60 + Number(sec)) * 1000 + Number(ms)
    const startMs = toMs(m[1], m[2], m[3], m[4])
    const endMs = toMs(m[5], m[6], m[7], m[8])
    const text = b.split(/\r?\n/).slice(b.includes('-->') ? 1 : 2).filter(l => !l.includes('-->') && !/^\d+$/.test(l.trim())).join(' ').replace(/<[^>]+>/g, '').trim()
    if (text) segs.push({ id: `T${String(idx++).padStart(4, '0')}`, startMs, endMs, text })
  }
  return segs
}

// ── High-Signal FFmpeg Scene + Semantic Anchor Keyframe Extractor (WebP) ────
const ANCHOR_PATTERN = /(看这张图|如图|对比表|如下表|参数|架构图|流程图|代码|终端|基准|表格|数据|跑分|演示|界面|配置|价格|benchmark|architecture|diagram|table|chart|code|slide|figure|graph|shown here|you can see|look at|screenshot|demo|terminal|pipeline)/i

async function probeDurationSec (videoPath) {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      videoPath
    ], { timeout: 15000 })
    const sec = Number(stdout.trim())
    return Number.isFinite(sec) && sec > 0 ? sec : 0
  } catch {
    return 0
  }
}

export async function extractHighSignalKeyframes (videoPath, outAssetDir, { transcriptSegments = [], durationMs = 0, maxFrames = 12 } = {}) {
  if (!videoPath || !fs.existsSync(videoPath)) return []
  const hasFfmpeg = await hasBinary('ffmpeg')
  if (!hasFfmpeg) return []

  fs.mkdirSync(outAssetDir, { recursive: true })
  const anchorTimestamps = new Set()
  const sceneTimestamps = new Set()

  // 1. Subtitle semantic anchors (pick +2s after visual cue for settled PPT/code/chart)
  for (const seg of transcriptSegments) {
    if (ANCHOR_PATTERN.test(seg.text || '')) {
      anchorTimestamps.add(Math.round((seg.startMs || 0) / 1000) + 2)
    }
  }

  // 2. FFmpeg scene-change timestamps via showinfo (streaming scan, zero intermediate JPEGs!)
  try {
    const { stderr } = await execFileAsync('ffmpeg', [
      '-i', videoPath,
      '-vf', 'fps=1,scale=480:-1,select=gt(scene\\,0.24),showinfo',
      '-f', 'null', '-'
    ], { maxBuffer: 16 * 1024 * 1024, timeout: 120000 })
    for (const m of stderr.matchAll(/pts_time:(\d+(?:\.\d+)?)/g)) {
      sceneTimestamps.add(Math.round(Number(m[1])))
    }
  } catch {
    // Scene scan fallback if stream has quirks
  }

  // 3. Determine video duration and distribute picks evenly across the FULL timeline
  const probedSec = durationMs > 0 ? durationMs / 1000 : await probeDurationSec(videoPath)
  const allRaw = [...anchorTimestamps, ...sceneTimestamps].filter(t => t >= 3)
  const totalDur = Math.max(probedSec, allRaw.length ? Math.max(...allRaw) + 5 : 0)

  // Bucket the full video into `maxFrames` temporal windows so frames cover intro, middle, and end
  const picked = []
  if (totalDur >= 20) {
    const startPad = Math.min(8, Math.floor(totalDur * 0.03))
    const endPad = Math.max(startPad + 10, Math.floor(totalDur * 0.96))
    const span = Math.max(10, endPad - startPad)
    const bucketSize = span / maxFrames
    for (let i = 0; i < maxFrames; i++) {
      const lo = startPad + i * bucketSize
      const hi = startPad + (i + 1) * bucketSize
      const mid = Math.round((lo + hi) / 2)
      const anchorsInBucket = [...anchorTimestamps].filter(t => t >= lo && t < hi).sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid))
      const scenesInBucket = [...sceneTimestamps].filter(t => t >= lo && t < hi).sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid))
      const chosen = anchorsInBucket[0] ?? scenesInBucket[0] ?? mid
      if (picked.length === 0 || Math.abs(chosen - picked[picked.length - 1]) >= 8) {
        picked.push(Math.round(chosen))
      }
    }
  } else {
    const sorted = [...new Set(allRaw)].sort((a, b) => a - b)
    for (const t of sorted) {
      if (picked.length === 0 || t - picked[picked.length - 1] >= 10) picked.push(t)
      if (picked.length >= maxFrames) break
    }
  }

  // 4. Extract crisp 1600p-max WebP frames directly at exact PTS
  const frames = []
  let idx = 1
  for (const sec of picked) {
    const fid = `F${String(idx++).padStart(4, '0')}`
    const outFile = path.join(outAssetDir, `${fid}.webp`)
    try {
      await execFileAsync('ffmpeg', [
        '-ss', String(sec),
        '-i', videoPath,
        '-frames:v', '1',
        '-vf', 'scale=min(1600\\,iw):-2',
        '-c:v', 'libwebp',
        '-quality', '82',
        '-y', outFile
      ], { timeout: 20000 })
      if (fs.existsSync(outFile) && fs.statSync(outFile).size > 512) {
        frames.push({
          id: fid,
          t: sec,
          filePath: outFile,
          bytes: fs.statSync(outFile).size
        })
      }
    } catch {
      // Ignore single-frame seek failure
    }
  }
  return frames
}

export function cleanupJobCache (jobCacheDir) {
  try {
    if (jobCacheDir && fs.existsSync(jobCacheDir)) {
      fs.rmSync(jobCacheDir, { recursive: true, force: true })
    }
  } catch {
    // Non-fatal cleanup
  }
}

// ── Bilibili Public View & Server-IP DASH Stream Resolver ──────────────────
const BILIBILI_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36'

export function sortBilibiliStreamUrls (urls) {
  const uniq = [...new Set((urls || []).filter(u => typeof u === 'string' && /^https?:\/\//.test(u)))]
  const rank = (u) => {
    const h = u.toLowerCase()
    if (h.includes('mcdn.bilivideo') || h.includes('szbdyd.com') || h.includes('pcdn')) return 2
    if (h.includes('upos-') || h.includes('akamaized.net') || h.includes('bilivideo.com')) return 0
    return 1
  }
  return uniq.sort((a, b) => rank(a) - rank(b))
}

function extractStreamUrls (streamObj) {
  if (!streamObj) return []
  return sortBilibiliStreamUrls([
    streamObj.baseUrl,
    streamObj.base_url,
    ...(Array.isArray(streamObj.backupUrl) ? streamObj.backupUrl : []),
    ...(Array.isArray(streamObj.backup_url) ? streamObj.backup_url : [])
  ])
}

export async function fetchBilibiliPublicView (bvid, partIndex = 1) {
  if (!bvid) return null
  const resp = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, {
    signal: AbortSignal.timeout(15000)
  })
  if (!resp.ok) return null
  const json = await resp.json()
  const d = json?.data
  if (!d) return null
  const pageObj = (d.pages || [])[Math.max(0, (Number(partIndex) || 1) - 1)] || (d.pages || [])[0]
  return {
    bvid: d.bvid || bvid,
    cid: String(pageObj?.cid || d.cid || ''),
    title: d.title || '',
    author: d.owner?.name || '',
    description: d.desc || '',
    publishedAt: d.pubdate ? new Date(d.pubdate * 1000).toISOString().slice(0, 10) : '',
    durationMs: Number(pageObj?.duration || d.duration || 0) * 1000
  }
}

export async function fetchBilibiliDashStreams (bvid, cid) {
  if (!bvid || !cid) return { audioUrls: [], videoUrls: [] }
  const resp = await fetch(
    `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}&fnval=16&qn=64`,
    {
      headers: { Referer: 'https://www.bilibili.com/' },
      signal: AbortSignal.timeout(15000)
    }
  )
  if (!resp.ok) return { audioUrls: [], videoUrls: [] }
  const json = await resp.json()
  const dash = json?.data?.dash
  if (!dash) return { audioUrls: [], videoUrls: [] }

  const audios = [...(dash.audio || [])].sort((a, b) => (a.bandwidth || 0) - (b.bandwidth || 0))
  const audioUrls = audios.length ? extractStreamUrls(audios[0]) : []

  const videos = (dash.video || []).filter(v => (v.height || 0) <= 720)
  const avcVideos = videos.filter(v => Number(v.codecid) === 7)
  const pool = avcVideos.length ? avcVideos : videos
  const sortedVideos = [...pool].sort((a, b) => {
    const rank = (v) => v.height === 480 ? 0 : v.height === 720 ? 1 : v.height === 360 ? 2 : 3
    return rank(a) - rank(b) || (a.bandwidth || 0) - (b.bandwidth || 0)
  })
  const videoUrls = sortedVideos.length ? extractStreamUrls(sortedVideos[0]) : []

  return { audioUrls, videoUrls }
}

async function fetchStreamToFile (urls, destPath, { referer = 'https://www.bilibili.com/', maxBytes = 120 * 1024 * 1024, timeoutMs = 120000 } = {}) {
  const candidates = sortBilibiliStreamUrls(Array.isArray(urls) ? urls : [urls])
  const errors = []
  const CHUNK_SIZE = 2 * 1024 * 1024 // 2 MB bounded DASH range (required by Bilibili Akamai/COS CDNs!)

  for (const streamUrl of candidates) {
    let parsed
    try {
      parsed = new URL(streamUrl)
      if (!['http:', 'https:'].includes(parsed.protocol)) continue
    } catch { continue }

    try {
      const deadline = Date.now() + timeoutMs
      const headersBase = {
        Referer: referer,
        Origin: 'https://www.bilibili.com',
        'User-Agent': BILIBILI_UA
      }

      // First bounded Range request (also reveals exact total length via Content-Range)
      const firstResp = await fetch(streamUrl, {
        headers: { ...headersBase, Range: `bytes=0-${CHUNK_SIZE - 1}` },
        signal: AbortSignal.timeout(Math.max(5000, deadline - Date.now()))
      })
      if (!firstResp.ok && firstResp.status !== 206) {
        errors.push(`${parsed.hostname}: HTTP ${firstResp.status}`)
        continue
      }

      let totalSize = 0
      const cr = firstResp.headers.get('content-range') || ''
      const crMatch = cr.match(/bytes\s+\d+-\d+\/(\d+)/i)
      if (crMatch) totalSize = Number(crMatch[1])
      else totalSize = Number(firstResp.headers.get('content-length') || 0)

      if (totalSize > maxBytes) {
        firstResp.body?.cancel()
        errors.push(`${parsed.hostname}: stream too large (${(totalSize / 1024 / 1024).toFixed(1)} MB > ${(maxBytes / 1024 / 1024).toFixed(0)} MB)`)
        continue
      }

      const fd = fs.openSync(destPath, 'w')
      let written = 0
      try {
        const firstBuf = Buffer.from(await firstResp.arrayBuffer())
        if (firstBuf.length > 0) {
          fs.writeSync(fd, firstBuf)
          written += firstBuf.length
        }

        // If server returned 206 Partial Content and more bytes remain, fetch subsequent 2MB ranges
        if (firstResp.status === 206 && totalSize > written) {
          while (written < totalSize) {
            const remainingMs = deadline - Date.now()
            if (remainingMs <= 0) throw new Error('Download timeout')
            const end = Math.min(totalSize - 1, written + CHUNK_SIZE - 1)
            const chunkResp = await fetch(streamUrl, {
              headers: { ...headersBase, Range: `bytes=${written}-${end}` },
              signal: AbortSignal.timeout(Math.max(5000, remainingMs))
            })
            if (chunkResp.status !== 206 && !chunkResp.ok) {
              throw new Error(`Chunk HTTP ${chunkResp.status} at offset ${written}`)
            }
            const buf = Buffer.from(await chunkResp.arrayBuffer())
            if (buf.length === 0) break
            fs.writeSync(fd, buf)
            written += buf.length
            if (written > maxBytes) throw new Error(`Stream exceeded ${(maxBytes / 1024 / 1024).toFixed(0)} MB cap`)
          }
        }
      } finally {
        fs.closeSync(fd)
      }

      if (written < 1024) {
        try { fs.unlinkSync(destPath) } catch {}
        errors.push(`${parsed.hostname}: empty body (${written}B)`)
        continue
      }
      return { filePath: destPath, bytes: written, host: parsed.hostname }
    } catch (err) {
      try { fs.unlinkSync(destPath) } catch {}
      errors.push(`${parsed.hostname}: ${String(err.message || err).slice(0, 80)}`)
    }
  }
  throw new Error(errors.length ? errors.join(' | ') : 'No valid stream URLs')
}

// ── Download Ephemeral Audio Stream & Transcode to Compact 32kbps Mono MP3 ──
export async function downloadAndCompressAudio (audioUrlsOrUrl, jobCacheDir, { referer = 'https://www.bilibili.com/', bvid = '', cid = '' } = {}) {
  fs.mkdirSync(jobCacheDir, { recursive: true })
  const rawFile = path.join(jobCacheDir, 'raw_audio.m4s')
  const mp3File = path.join(jobCacheDir, 'audio_32k.mp3')

  const initialUrls = Array.isArray(audioUrlsOrUrl) ? audioUrlsOrUrl : (audioUrlsOrUrl ? [audioUrlsOrUrl] : [])
  let downloaded = null
  let firstErr = null

  if (initialUrls.length > 0) {
    try {
      downloaded = await fetchStreamToFile(initialUrls, rawFile, { referer, maxBytes: 80 * 1024 * 1024, timeoutMs: 90000 })
    } catch (err) {
      firstErr = err
    }
  }

  // Cross-IP / PCDN fallback: re-request Bilibili playurl directly from the server's own IP!
  if (!downloaded && bvid && cid) {
    const fresh = await fetchBilibiliDashStreams(bvid, cid)
    if (fresh.audioUrls.length > 0) {
      downloaded = await fetchStreamToFile(fresh.audioUrls, rawFile, { referer, maxBytes: 80 * 1024 * 1024, timeoutMs: 90000 })
    }
  }

  if (!downloaded) {
    throw firstErr || new Error('无法获取 B站音频流')
  }

  const ok = await hasBinary('ffmpeg')
  if (!ok) return { filePath: rawFile, format: 'mp4', bytes: downloaded.bytes }

  await execFileAsync('ffmpeg', [
    '-i', rawFile,
    '-ac', '1',
    '-ar', '16000',
    '-b:a', '32k',
    '-y', mp3File
  ], { timeout: 60000 })

  try { fs.unlinkSync(rawFile) } catch {}
  return { filePath: mp3File, format: 'mp3', bytes: fs.statSync(mp3File).size }
}

// ── Download Ephemeral Compact Video Stream for FFmpeg Keyframe Extraction ──
export async function downloadVideoForKeyframes (videoUrlsOrUrl, jobCacheDir, { referer = 'https://www.bilibili.com/', bvid = '', cid = '', maxBytes = 120 * 1024 * 1024 } = {}) {
  fs.mkdirSync(jobCacheDir, { recursive: true })
  const tempVideo = path.join(jobCacheDir, 'temp_video.m4s')
  const initialUrls = Array.isArray(videoUrlsOrUrl) ? videoUrlsOrUrl : (videoUrlsOrUrl ? [videoUrlsOrUrl] : [])

  if (initialUrls.length > 0) {
    try {
      return await fetchStreamToFile(initialUrls, tempVideo, { referer, maxBytes, timeoutMs: 120000 })
    } catch {
      // Fall through to server-IP playurl
    }
  }

  if (bvid && cid) {
    const fresh = await fetchBilibiliDashStreams(bvid, cid)
    if (fresh.videoUrls.length > 0) {
      return await fetchStreamToFile(fresh.videoUrls, tempVideo, { referer, maxBytes, timeoutMs: 120000 })
    }
  }
  return null
}
