// Media, Keyframe & Fallback Fetcher (yt-dlp / FFmpeg WebP / Public HTML Readability-lite)
// Guarantees temporary media (MP4/WAV/candidates) is ALWAYS cleaned up after extraction!

import fs from 'node:fs'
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

// ── yt-dlp Fallback (Metadata + Subtitles + Optional Temp Video for Keyframes) ─
export async function fetchVideoViaYtDlp (url, jobCacheDir, { needSubtitles = true, needVideo = false } = {}) {
  const ok = await hasBinary('yt-dlp')
  if (!ok) {
    return { available: false, warning: '服务端未安装 yt-dlp，需通过 Chrome 扩展捕获字幕与元数据' }
  }
  fs.mkdirSync(jobCacheDir, { recursive: true })

  // 1. Fetch metadata JSON
  const { stdout } = await execFileAsync('yt-dlp', ['--dump-single-json', '--no-warnings', url], {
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
      await execFileAsync('yt-dlp', [
        '--skip-download', '--write-subs', '--write-auto-subs',
        '--sub-langs', 'zh-Hans,zh-CN,zh,ai-zh,en,en-US',
        '--sub-format', 'json3/srt/vtt',
        '-o', path.join(jobCacheDir, 'sub.%(ext)s'),
        url
      ], { timeout: 60000 })
      const subFile = fs.readdirSync(jobCacheDir).find(f => /\.(json3|vtt|srt)$/i.test(f))
      if (subFile) {
        result.transcriptSegments = parseSubtitleFile(path.join(jobCacheDir, subFile))
      }
    } catch {
      // Subtitles unavailable; caller handles Whisper fallback or needs_capture
    }
  }

  // 3. Optionally download capped <=1080p stream purely for keyframe extraction (deleted immediately after!)
  if (needVideo) {
    const outTpl = path.join(jobCacheDir, 'temp_video.%(ext)s')
    await execFileAsync('yt-dlp', [
      '-f', 'bestvideo[height<=1080][ext=mp4]/best[height<=1080][ext=mp4]/best',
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
const ANCHOR_PATTERN = /(看这张图|如图|对比表|如下表|参数|架构图|流程图|代码|终端|基准|benchmark|architecture|diagram|table|chart|code|slide)/i

export async function extractHighSignalKeyframes (videoPath, outAssetDir, { transcriptSegments = [], maxFrames = 16 } = {}) {
  if (!videoPath || !fs.existsSync(videoPath)) return []
  const hasFfmpeg = await hasBinary('ffmpeg')
  if (!hasFfmpeg) return []

  fs.mkdirSync(outAssetDir, { recursive: true })
  const candidateTimestamps = new Set()

  // 1. Subtitle semantic anchors (pick +2s after visual cue for settled PPT/code)
  for (const seg of transcriptSegments) {
    if (ANCHOR_PATTERN.test(seg.text || '')) {
      candidateTimestamps.add(Math.round((seg.startMs || 0) / 1000) + 2)
    }
  }

  // 2. FFmpeg scene-change timestamps via showinfo (streaming scan, zero intermediate JPEGs!)
  try {
    const { stderr } = await execFileAsync('ffmpeg', [
      '-i', videoPath,
      '-vf', 'fps=1,scale=480:-1,select=gt(scene\\,0.28),showinfo',
      '-f', 'null', '-'
    ], { maxBuffer: 16 * 1024 * 1024, timeout: 120000 })
    for (const m of stderr.matchAll(/pts_time:(\d+(?:\.\d+)?)/g)) {
      candidateTimestamps.add(Math.round(Number(m[1])))
    }
  } catch {
    // Scene scan fallback if stream has quirks
  }

  // Sort and enforce >=12s spacing to suppress redundant frames
  const sortedTs = [...candidateTimestamps].filter(t => t >= 2).sort((a, b) => a - b)
  const picked = []
  for (const t of sortedTs) {
    if (picked.length === 0 || t - picked[picked.length - 1] >= 12) {
      picked.push(t)
    }
    if (picked.length >= maxFrames) break
  }

  // Extract crisp 1600p-max WebP frames directly at exact PTS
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
      if (fs.existsSync(outFile)) {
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

// ── Download Ephemeral Audio Stream & Transcode to Compact 32kbps Mono MP3 ──
export async function downloadAndCompressAudio (audioUrl, jobCacheDir, { referer = 'https://www.bilibili.com/' } = {}) {
  const parsed = new URL(audioUrl)
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Invalid audio stream URL')
  fs.mkdirSync(jobCacheDir, { recursive: true })
  const rawFile = path.join(jobCacheDir, 'raw_audio.m4s')
  const mp3File = path.join(jobCacheDir, 'audio_32k.mp3')

  const resp = await fetch(audioUrl, {
    headers: {
      Referer: referer,
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36'
    },
    signal: AbortSignal.timeout(90000)
  })
  if (!resp.ok) throw new Error(`Audio stream HTTP ${resp.status}`)
  const buf = Buffer.from(await resp.arrayBuffer())
  fs.writeFileSync(rawFile, buf)

  const ok = await hasBinary('ffmpeg')
  if (!ok) return { filePath: rawFile, format: 'mp4', bytes: buf.length }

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
