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

// Deterministic Markdown export from canonical structured Card JSON (zero drift!)
export function renderCardToMarkdown (card) {
  const published = (card.published || 'unknown').slice(0, 10)
  const lines = [
    '---',
    `id: ${yamlStr(card.id)}`,
    'schemaVersion: 2',
    `kind: ${yamlStr(card.kind)}`,
    `platform: ${yamlStr(card.platform)}`,
    `title: ${yamlStr(card.title)}`,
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
    '',
    `- **来源**：[${card.platform}](${card.url}) | **作者**：${card.author || 'Unknown'} | **日期**：${published}${card.duration ? ` | **时长**：${card.duration}` : ''}`,
    ''
  ].filter(v => v !== null)

  if (card.warnings?.length) {
    lines.push(`> ⚠️ **数据提示**：${card.warnings.join('；')}`, '')
  }

  const tldr = card.tldr || card.verdict?.text || card.thesis?.text || card.thesis || ''
  if (tldr) {
    lines.push(`> **TL;DR**：${tldr}`, '')
  }

  if (card.kind === 'video') {
    if (card.takeaways?.length) {
      lines.push('## 核心要点速览', '')
      for (const tk of card.takeaways) {
        const text = typeof tk === 'string' ? tk : tk.text
        if (text) lines.push(`- ${text}`)
      }
      lines.push('')
    }
    if (card.guide) {
      lines.push('## 全片深度导读', '', card.guide, '')
    }
    if (card.data_points?.length) {
      lines.push('## 关键实验与数据速览', '', '| 指标/项目 | 数值/结论 | 语境 | 时点 |', '|---|---|---|---|')
      for (const d of card.data_points) {
        const ts = d.t != null ? `[${formatDuration(d.t)}](${timestampHref(card.url, d.t)})` : '—'
        lines.push(`| ${d.metric || ''} | ${d.value || ''} | ${d.context || ''} | ${ts} |`)
      }
      lines.push('')
    }
    if (card.timeline?.length) {
      lines.push('## 时间轴导航', '')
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
      lines.push('## 课程问答精选（Q&A）', '')
      for (const item of card.qa) {
        const ts = item.t != null ? ` [${formatDuration(item.t)}](${timestampHref(card.url, item.t)})` : ''
        lines.push(`### Q：${item.q}${ts}`, '', item.a, '')
      }
    }
    if (card.limits) lines.push('## 边界与局限', '', card.limits, '')
  } else if (card.kind === 'discussion') {
    if (card.op?.summary) {
      lines.push('## 主贴问题', '', card.op.summary)
      if (card.op.quote) lines.push('', `> "${card.op.quote}"`)
      lines.push('')
    }
    for (const st of card.stances || []) {
      const wt = st.weightPct != null ? `（高赞权重 ${st.weightPct}%）` : ''
      lines.push(`## 阵营：${st.label}${wt}`, '', st.argument, '')
      for (const ev of st.evidence || []) {
        lines.push(`> "${ev.quote}"${ev.translation ? `\n> 译：${ev.translation}` : ''} — ${ev.author || ev.c}`, '')
      }
    }
    if (card.strongest_counter?.why) {
      lines.push('## 最强反方', '', card.strongest_counter.why, '')
    }
    if (card.practical?.length) {
      lines.push('## 可执行实操', '')
      for (const p of card.practical) lines.push(`- ${p.text}`)
      lines.push('')
    }
    if (card.open_questions?.length) {
      lines.push('## 未解问题', '')
      for (const q of card.open_questions) lines.push(`- ${q}`)
      lines.push('')
    }
  } else if (card.kind === 'thread') {
    lines.push('## 论证链', '')
    ;(card.chain || []).forEach((step, idx) => {
      const refs = step.refs?.length ? `（推文 #${step.refs.join(', #')}）` : ''
      lines.push(`### ${idx + 1}. ${step.heading || `步骤 ${idx + 1}`}${refs}`, '', step.prose, '')
    })
    if (card.self_reported?.length) {
      lines.push('## 待验证的作者自述', '')
      for (const sr of card.self_reported) lines.push(`- [作者自述] ${sr.text}`)
      lines.push('')
    }
    if (card.replies?.length) {
      lines.push('## 高价值回复与纠错', '')
      for (const rep of card.replies) lines.push(`- **[${rep.kind || '补充'}]** ${rep.text}`)
      lines.push('')
    }
    if (card.resources?.length) {
      lines.push('## 提及资源', '')
      for (const r of card.resources) lines.push(`- [${r.title || r.url}](${r.url})`)
      lines.push('')
    }
  } else {
    // article
    if (card.thesis?.supports?.length) {
      lines.push('## 核心支撑', '')
      for (const s of card.thesis.supports) lines.push(`- ${s}`)
      lines.push('')
    }
    for (const sec of card.sections || []) {
      lines.push(`## ${sec.heading}`, '', sec.prose, '')
    }
    if (card.quotes?.length) {
      lines.push('## 原文金句', '')
      for (const q of card.quotes) {
        lines.push(`> "${q.text}"${q.translation ? `\n> 译：${q.translation}` : ''}`, '')
      }
    }
    if (card.data?.length) {
      lines.push('## 关键数据', '', '| 数值 | 语境 | 时点 |', '|---|---|---|')
      for (const d of card.data) lines.push(`| ${d.value} | ${d.context} | ${d.as_of || '—'} |`)
      lines.push('')
    }
    if (card.stance) lines.push('## 作者立场与利益相关', '', card.stance, '')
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
  const topics = topicsMap.get(id) || []

  if (fs.existsSync(jsonPath)) {
    const card = JSON.parse(fs.readFileSync(jsonPath, 'utf8'))
    const markdown = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, 'utf8') : renderCardToMarkdown(card)
    return {
      ...card,
      schemaVersion: card.schemaVersion || 2,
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
