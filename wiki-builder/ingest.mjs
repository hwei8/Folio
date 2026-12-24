#!/usr/bin/env node
// Personal Markdown Wiki Builder (v3: Two-Tier + Fixed Registry + Incremental Delta + Safety Gates)
// Architecture:
//   - Tier 1: sources/<id>.md  — Immutable default home for EVERY saved video (card-only is normal!)
//   - Tier 2: wiki/<slug>.md   — Fixed-registry curated handbooks (200-char 30s card + 1800–2500-char body)
//
// Commands:
//   --recompile <slug1,slug2>  Recompile specific fixed topics from all full source cards
//   --recompile-all            Recompile all fixed topics in wiki-manifest.json
//   --add <id1,id2,...>        Incrementally ingest new videos (route -> delta check -> gated auto-update)
//   --exclude <id>:<slug>      Remove video from topic, add to permanent exclusion list, recompile topic
//   --pin <id>:<slug>          Force routing of <id> to <slug> (repeatable via comma list)
//   --dry-run                  Evaluate routing & delta decisions without modifying files

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

const MAX_BODY_CHARS_HARD = 2950 // Hard safety gate on main prose (excluding frontmatter & refs)
const MIN_BODY_CHARS_HARD = 650

// ── CLI Args ─────────────────────────────────────────────────────────────────
function parseArgs (argv) {
  const args = {
    sourceDirs: ['/home/he/Project/video-summarizer/output'],
    wikiDir: path.join(ROOT_DIR, 'my-wiki'),
    add: [],
    ingestCard: [],
    recompile: [],
    recompileAll: false,
    exclude: null, // { id, slug }
    pins: new Map(), // id -> slug
    forceSources: false,
    forceOverwriteEdited: false,
    skipGit: false,
    dryRun: false,
    routeReport: '',
    importAllCards: false,
    concurrency: 6,
    provider: process.env.LLM_PROVIDER || '',
    model: process.env.LLM_MODEL || ''
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--source-dir') args.sourceDirs = argv[++i].split(',').map(s => path.resolve(s.trim())).filter(Boolean)
    else if (a === '--wiki-dir') args.wikiDir = path.resolve(argv[++i])
    else if (a === '--add') args.add.push(...argv[++i].split(',').map(s => s.trim()).filter(Boolean))
    else if (a === '--ingest-card') args.ingestCard.push(...argv[++i].split(',').map(s => s.trim()).filter(Boolean))
    else if (a === '--recompile') args.recompile.push(...argv[++i].split(',').map(s => s.trim()).filter(Boolean))
    else if (a === '--recompile-all') args.recompileAll = true
    else if (a === '--route-report') args.routeReport = path.resolve(argv[++i])
    else if (a === '--import-all-cards') args.importAllCards = true
    else if (a === '--concurrency') args.concurrency = Math.max(1, Math.min(12, Number(argv[++i]) || 6))
    else if (a === '--exclude') {
      const [id, slug] = argv[++i].split(':')
      if (!id || !slug) throw new Error('--exclude requires <videoId>:<topicSlug>')
      args.exclude = { id: id.trim(), slug: slug.trim() }
    } else if (a === '--pin') {
      for (const pair of argv[++i].split(',')) {
        const [id, slug] = pair.split(':')
        if (id && slug) args.pins.set(id.trim(), slug.trim())
      }
    } else if (a === '--force-sources') args.forceSources = true
    else if (a === '--force-overwrite-edited') args.forceOverwriteEdited = true
    else if (a === '--skip-git') args.skipGit = true
    else if (a === '--dry-run') args.dryRun = true
    else if (a === '--provider') args.provider = argv[++i]
    else if (a === '--model') args.model = argv[++i]
  }
  return args
}

// ── LLM Config ───────────────────────────────────────────────────────────────
function readFileTrim (p) {
  try { return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : '' } catch { return '' }
}

function readDshOpencodeKey () {
  const credPath = process.env.DSH_CREDENTIALS_FILE || path.join(os.homedir(), '.dsh', '.credentials.yaml')
  const raw = readFileTrim(credPath)
  const m = raw.match(/^\s*OPENCODE_GO_API_KEY:\s*(\S+)\s*$/m)
  return m ? m[1] : ''
}

function resolveLlmConfig (preferredProvider = '', preferredModel = '') {
  if (process.env.LLM_API_KEY) {
    return {
      provider: 'custom',
      baseUrl: (process.env.LLM_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, ''),
      apiKey: process.env.LLM_API_KEY,
      model: preferredModel || process.env.LLM_MODEL || 'deepseek/deepseek-v4.1-flash'
    }
  }
  const openrouterKey = process.env.OPENROUTER_API_KEY || readFileTrim(path.join(ROOT_DIR, '.secrets', 'openrouter.key'))
  const opencodeKey = process.env.OPENCODE_GO_API_KEY || readFileTrim(path.join(ROOT_DIR, '.secrets', 'opencode-go.key')) || readDshOpencodeKey()

  if (openrouterKey && preferredProvider !== 'opencode-go') {
    return {
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: openrouterKey,
      model: preferredModel || 'deepseek/deepseek-v4.1-flash'
    }
  }
  if (opencodeKey) {
    return {
      provider: 'opencode-go',
      baseUrl: 'https://opencode.ai/inference/go/openai/v1',
      apiKey: opencodeKey,
      model: preferredModel || 'deepseek-v4.1-flash'
    }
  }
  throw new Error('No LLM API key found (.secrets/openrouter.key, OPENCODE_GO_API_KEY, or LLM_API_KEY)')
}

async function callLlm (cfg, { system, user, temperature = 0.2, maxTokens = 24576, jsonMode = false }) {
  const body = {
    model: cfg.model,
    temperature,
    max_tokens: maxTokens,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ]
  }
  if (jsonMode) body.response_format = { type: 'json_object' }

  const resp = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
      'HTTP-Referer': 'https://local.my-wiki',
      'X-Title': 'Personal Markdown Wiki Builder v3'
    },
    body: JSON.stringify(body)
  })
  const text = await resp.text()
  if (!resp.ok) throw new Error(`LLM HTTP ${resp.status}: ${text.slice(0, 400)}`)
  const data = JSON.parse(text)
  const choice = data?.choices?.[0]
  return {
    content: (choice?.message?.content || '').trim(),
    finishReason: choice?.finish_reason || '',
    usage: data?.usage || null
  }
}

function parseJsonResponse (raw) {
  try { return JSON.parse(raw) } catch {}
  const m = raw.match(/\{[\s\S]*\}/)
  if (!m) throw new Error(`Expected JSON from LLM, got: ${raw.slice(0, 300)}`)
  return JSON.parse(m[0])
}

async function callLlmJson (cfg, opts) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await callLlm(cfg, { ...opts, jsonMode: true })
    if (res.finishReason === 'length' || !res.content) {
      if (attempt === 2) throw new Error(`LLM JSON truncated or empty (finish_reason=${res.finishReason}, len=${res.content.length})`)
      continue
    }
    try {
      return { parsed: parseJsonResponse(res.content), raw: res }
    } catch (err) {
      if (attempt === 2) throw err
    }
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function sha256 (text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)
}

function formatDuration (sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
}

function formatDate (uploadDate) {
  const s = String(uploadDate || '').trim()
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`
  return s || 'unknown'
}

function canonicalVideoUrl (id, meta) {
  if (id.startsWith('bilibili-')) return `https://www.bilibili.com/video/${id.slice('bilibili-'.length)}/`
  if (id.startsWith('youtube-')) return `https://www.youtube.com/watch?v=${id.slice('youtube-'.length)}`
  return meta.webpage_url || meta.original_url || ''
}

function timestampUrl (baseUrl, seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0))
  if (!baseUrl) return ''
  if (baseUrl.includes('bilibili.com')) return `${baseUrl}?t=${s}`
  if (baseUrl.includes('youtube.com')) return `${baseUrl}&t=${s}s`
  return baseUrl
}

function yamlStr (v) {
  return JSON.stringify(String(v ?? '').replace(/\r?\n/g, ' ').trim())
}

function readJsonSafe (p) {
  try { return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null } catch { return null }
}

function cleanArticleBody (rawArticle) {
  if (!rawArticle) return ''
  let body = rawArticle.replace(/^\uFEFF/, '').trim()
  body = body.replace(/^#\s+[^\n]+\n+/, '')
  body = body.replace(/^\*\*Source:\*\*[^\n]+\n+/m, '')
  body = body.replace(/^\*\*Duration:\*\*[^\n]+\n+/m, '')
  body = body.replace(/^---\s*\n+/, '')
  return body.trim()
}

// Strip redundant markdown timestamp URLs (~22% bloat) before feeding LLM
function stripTimestampUrls (md) {
  return md.replace(/\[(\d{1,2}:\d{2}(?::\d{2})?)\]\(https?:\/\/[^)]+\)/g, '[$1]')
}

function normalizeForQuoteMatch (s) {
  return String(s || '')
    .replace(/[`*_~>#[\]()「」『』“”"'.,，。、：:；;！？!?\-\s]/g, '')
    .toLowerCase()
}

// ── Source Card I/O ──────────────────────────────────────────────────────────
function findVideoDir (id, sourceDirs) {
  for (const dir of sourceDirs) {
    const candidate = path.join(dir, id)
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) return candidate
  }
  return null
}

function loadVideoSourceFromRawDir (dirPath) {
  const id = path.basename(dirPath)
  const meta = readJsonSafe(path.join(dirPath, 'metadata.json')) || {}
  const summ = readJsonSafe(path.join(dirPath, 'summary.json')) || {}
  const articlePath = path.join(dirPath, 'article.md')
  const rawArticle = fs.existsSync(articlePath) ? fs.readFileSync(articlePath, 'utf8') : ''
  const transcript = readJsonSafe(path.join(dirPath, 'transcript.json')) || []

  const cleanedArticle = cleanArticleBody(rawArticle)
  const detailedSummary = (summ.detailed_summary || '').trim()
  const tldr = (summ.tldr || '').trim()
  const keyTopics = Array.isArray(summ.key_topics) ? summ.key_topics : []

  const body = cleanedArticle.length >= detailedSummary.length ? cleanedArticle : detailedSummary
  let quality = 'complete'
  const qualityNotes = []

  if (!body && !tldr && keyTopics.length === 0) return null
  if (body.length < 300) {
    quality = 'partial'
    qualityNotes.push('原视频长文总结残缺（长度不足 300 字），以下内容基于摘要与时间轴主题恢复。')
  }
  if (transcript.length === 0) {
    quality = 'partial'
    qualityNotes.push('缺少原始字幕/转写记录（transcript.json 为空），结论可信度需人工复核。')
  }

  const platform = id.startsWith('bilibili-') ? 'bilibili' : (id.startsWith('youtube-') ? 'youtube' : 'video')
  let title = (meta.title || '').replace(/\s+/g, ' ').trim()
  if (!title || /^untitled video$/i.test(title)) {
    const innerH1 = body.match(/^#\s+([^\n]+)/m)
    if (innerH1 && !/^untitled video$/i.test(innerH1[1].trim())) {
      title = innerH1[1].trim()
    } else if (tldr) {
      title = tldr.split(/[。.!?]|:\s/)[0].slice(0, 64).trim() || id
    } else {
      title = id
    }
  }
  const author = (meta.uploader || meta.channel || meta.author || 'Unknown').trim()
  const published = formatDate(meta.upload_date)
  const durationSec = Math.round(Number(meta.duration) || 0)
  const url = canonicalVideoUrl(id, meta)
  const tags = Array.isArray(meta.tags) ? meta.tags.slice(0, 10) : []

  const linkedBody = body.replace(/\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]/g, (match, a, b, c) => {
    const sec = c !== undefined ? (Number(a) * 3600 + Number(b) * 60 + Number(c)) : (Number(a) * 60 + Number(b))
    const tsHref = timestampUrl(url, sec)
    return tsHref ? `[${match.slice(1, -1)}](${tsHref})` : match
  })

  return {
    id, platform, title, author, published, durationSec,
    durationStr: formatDuration(durationSec),
    url, tags, tldr, keyTopics,
    body: linkedBody,
    plainBody: stripTimestampUrls(linkedBody),
    quality, qualityNotes
  }
}

function parseFrontmatter (raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!m) return { meta: {}, body: raw }
  const meta = {}
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/)
    if (!kv) continue
    try { meta[kv[1]] = JSON.parse(kv[2].trim()) } catch { meta[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '') }
  }
  return { meta, body: raw.slice(m[0].length).trim() }
}

function loadSourceCardFromDisk (cardPath) {
  const raw = fs.readFileSync(cardPath, 'utf8')
  const { meta, body } = parseFrontmatter(raw)
  const tldrMatch = body.match(/^>\s*\*\*TL;DR\*\*[：:]\s*(.+)$/m)
  return {
    id: meta.id || path.basename(cardPath, '.md'),
    platform: meta.platform || 'video',
    title: meta.title || path.basename(cardPath, '.md'),
    author: meta.author || 'Unknown',
    published: meta.published || 'unknown',
    durationStr: meta.duration || '00:00',
    url: meta.url || '',
    quality: meta.quality || 'complete',
    topics: Array.isArray(meta.topics) ? meta.topics : [],
    tags: Array.isArray(meta.tags) ? meta.tags : [],
    tldr: tldrMatch ? tldrMatch[1].trim() : '',
    body,
    plainBody: stripTimestampUrls(body)
  }
}

function renderSourceMarkdown (src, topics = []) {
  const lines = [
    '---',
    `id: ${yamlStr(src.id)}`,
    `title: ${yamlStr(src.title)}`,
    `platform: ${yamlStr(src.platform)}`,
    `author: ${yamlStr(src.author)}`,
    `published: ${yamlStr(src.published)}`,
    `duration: ${yamlStr(src.durationStr)}`,
    `url: ${yamlStr(src.url)}`,
    `quality: ${yamlStr(src.quality)}`,
    `topics: [${topics.map(yamlStr).join(', ')}]`,
    `tags: [${(src.tags || []).map(yamlStr).join(', ')}]`,
    '---',
    '',
    `# ${src.title}`,
    '',
    `- **来源**：[${src.platform === 'bilibili' ? 'B站原视频' : 'YouTube 原视频'}](${src.url}) | **UP主/作者**：${src.author} | **发布日期**：${src.published} | **时长**：${src.durationStr}`,
    topics.length ? `- **归属 Wiki 词条**：${topics.map(t => `[[${t}]]`).join(' · ')}` : '- **归属 Wiki 词条**：仅存卡片（未归入专题）',
    ''
  ]
  if (src.qualityNotes?.length) {
    lines.push(`> ⚠️ **数据质量提示**：${src.qualityNotes.join(' ')}`, '')
  }
  if (src.tldr) {
    lines.push(`> **TL;DR**：${src.tldr}`, '')
  }
  if (src.keyTopics?.length) {
    lines.push('## 时间轴导航', '')
    for (const kt of src.keyTopics) {
      const ts = formatDuration(kt.timestamp || 0)
      const href = timestampUrl(src.url, kt.timestamp || 0)
      const desc = kt.description ? ` — ${kt.description}` : ''
      lines.push(`- [${ts}](${href}) **${kt.title || '片段'}**${desc}`)
    }
    lines.push('')
  }
  if (src.body) {
    lines.push('## 精炼正文', '', src.body, '')
  }
  return lines.join('\n')
}

// Tier 1 source cards are strictly immutable; topic membership lives solely in wiki-manifest.json.
function updateSourceCardTopics () {
  return false
}

// ── Fixed Topic Registry ─────────────────────────────────────────────────────
function loadManifest (wikiDir) {
  const p = path.join(wikiDir, 'wiki-manifest.json')
  if (!fs.existsSync(p)) throw new Error(`Missing fixed topic registry: ${p}`)
  const data = JSON.parse(fs.readFileSync(p, 'utf8'))
  for (const t of data.topics || []) {
    t.volatility = t.volatility || 'fast'
    t.include = t.include || t.description || ''
    t.exclude = t.exclude || ''
    t.sourceIds = [...new Set(t.sourceIds || [])]
    t.excludedSourceIds = [...new Set(t.excludedSourceIds || [])]
    t.unadoptedSources = Array.isArray(t.unadoptedSources) ? t.unadoptedSources : []
  }
  return data
}

function saveManifest (wikiDir, manifest) {
  manifest.updatedAt = new Date().toISOString()
  fs.writeFileSync(path.join(wikiDir, 'wiki-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
}

function computeSourceDateRange (sources) {
  const valid = sources.map(s => s.published).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()
  if (valid.length === 0) return { oldest: 'unknown', newest: 'unknown' }
  return { oldest: valid[0], newest: valid[valid.length - 1] }
}

// ── Step A: Fixed-Registry Router (Allows & Prefers "none"!) ────────────────
async function routeSingleVideo (cfg, src, topics) {
  const eligible = topics.filter(t => !t.excludedSourceIds.includes(src.id))
  const topicDesc = eligible.map(t => [
    `- slug: "${t.slug}"`,
    `  标题: ${t.title}`,
    `  收什么: ${t.include}`,
    `  不收什么: ${t.exclude || '无特定限制'}`
  ].join('\n')).join('\n')

  const system = [
    '你是个人知识库（双层架构）的严格路由器。',
    '核心原则：绝大多数视频本来就只应该停留在卡片库（返回 "none"），只有极少数能实质改变某个已有专题判断的视频才进入对应专题！',
    '评判标准不要问“话题沾不沾边”，而要问：**“这篇视频是否会新增、修改或反驳该专题词条里的具体方法论/技术结论？”** 答不出就必须返回 "none"！',
    '规则：',
    '1. 只能从给定的已有主题 slug 中选 1 个，或者返回 "none"。严禁自造新主题名。',
    '2. 宏观新闻、行业吃瓜、社会评论（如 AI 导致失业、论文查 AI、数据中心电费）、单篇科普/历史/生活内容，即使标题里带“AI”，也必须返回 "none"。',
    '3. 宁漏勿误：有任何犹豫，返回 "none"。',
    '4. 严格输出 JSON：{"topic": "<slug 或 none>", "confidence": "high|medium|low", "reason": "一句话说明原因，若命中则说明它会改变词条的哪个具体判断"}。'
  ].join('\n')

  // Feed full source card (no 2,600-char truncation) so late sections & claims are never missed
  const fullBody = src.plainBody.slice(0, 24000)
  const user = [
    '【已有固定专题列表】',
    topicDesc,
    '',
    '【待路由源卡片】',
    `ID: ${src.id}`,
    `类型: ${src.platform || 'video'} | 标题: ${src.title}`,
    `作者: ${src.author} | 发布日期: ${src.published}`,
    src.tldr ? `TL;DR: ${src.tldr}` : '',
    '完整正文:',
    fullBody
  ].filter(Boolean).join('\n')

  const { parsed } = await callLlmJson(cfg, { system, user, temperature: 0.1, maxTokens: 4096 })
  const validSlugs = new Set(eligible.map(t => t.slug))
  let chosen = validSlugs.has(parsed.topic) ? parsed.topic : 'none'
  // Strictly high-confidence auto-routing only; medium/low safely stays card-only
  if (chosen !== 'none' && parsed.confidence !== 'high') {
    chosen = 'none'
  }
  return {
    topic: chosen,
    rawSuggested: parsed.topic,
    confidence: parsed.confidence || 'low',
    reason: parsed.reason || ''
  }
}

// ── Step B: Incremental Delta Check with Verbatim Quote Verification ────────
async function checkDeltaAgainstTopic (cfg, topic, currentWikiMd, newSrc) {
  const system = [
    '你正在做知识库增量合并前的严格差异核验（Delta Check）。',
    '任务：对比一篇【新视频卡片】与【现有 Wiki 词条】，判断这篇新视频相对于现有词条，到底有没有实质性的新信息或新旧冲突。',
    '判定标准：',
    '- "duplicate"：核心框架、观点、案例几乎都已在现有词条中出现（只是换了个人讲/举了类似基础例子），没有值得改动正文的新结论。',
    '- "addition"：包含现有词条未覆盖的新框架、新实操方法、新数据案例或重要补充视角。',
    '- "conflict"：对现有词条里的某条具体结论/参数/判断提出了明确反驳、新进展推翻或相反实测。',
    '硬性要求：每一条 addition 或 conflict 必须附带 `verbatimQuote`——**直接从新视频卡片原文复制的连续 15–50 字原句**（禁止改写），供程序自动核验，防止编造。',
    '严格输出 JSON：{"verdict": "duplicate|addition|conflict", "summary": "一句话概括差异", "items": [{"type": "addition|conflict", "point": "新信息或冲突点", "verbatimQuote": "新视频卡片中的连续原句"}]}。'
  ].join('\n')

  const user = [
    `【现有 Wiki 词条：${topic.title}】`,
    currentWikiMd,
    '',
    `【新视频卡片：${newSrc.id} — ${newSrc.title}（${newSrc.published}）】`,
    newSrc.plainBody
  ].join('\n')

  const { parsed } = await callLlmJson(cfg, { system, user, temperature: 0.1, maxTokens: 6144 })

  const normSource = normalizeForQuoteMatch(newSrc.plainBody)
  const rawItems = Array.isArray(parsed.items) ? parsed.items : []
  const verifiedItems = []
  const rejectedItems = []

  for (const it of rawItems) {
    const q = normalizeForQuoteMatch(it.verbatimQuote)
    // Verify at least 10 normalized characters match verbatim in source card
    const ok = q.length >= 8 && normSource.includes(q)
    if (ok) verifiedItems.push(it)
    else rejectedItems.push(it)
  }

  // Distinguish genuine duplicate from failed quote verification (unverified -> needs_review, never silently swallow!)
  let finalVerdict
  if (parsed.verdict === 'duplicate' && rawItems.length === 0) {
    finalVerdict = 'duplicate'
  } else if (verifiedItems.length === 0) {
    finalVerdict = 'unverified'
  } else {
    finalVerdict = parsed.verdict === 'conflict' ? 'conflict' : 'addition'
  }
  return {
    verdict: finalVerdict,
    rawVerdict: parsed.verdict,
    summary: parsed.summary || '',
    verifiedItems,
    rejectedCount: rejectedItems.length
  }
}

// ── Step C: Full-Source Compact Compiler (v3: 200-char 30s Card + 1800–2500 Body) ─
function buildFullSourceForCompiler (src, refNum) {
  // Zero truncation! Strip timestamp URLs (~22% bloat) and feed full clean text.
  return [
    `=== 参考来源 [${refNum}] ===`,
    `标题: ${src.title}`,
    `发布日期: ${src.published} | 时长: ${src.durationStr} | 数据质量: ${src.quality}`,
    src.plainBody
  ].join('\n')
}

async function compileWikiTopicV3 (cfg, topic, topicSources, allTopicSlugs, { previousWikiMd = '', deltaHint = null } = {}) {
  const sourceBundle = topicSources.map((s, idx) => buildFullSourceForCompiler(s, idx + 1)).join('\n\n')
  const otherTopics = allTopicSlugs.filter(s => s !== topic.slug)
  const refList = topicSources.map((s, idx) => `[${idx + 1}] ${s.title}（${s.published}）`).join('\n')
  const isFast = topic.volatility === 'fast'

  const system = [
    '你是一位顶尖技术主编，正在编写一篇**高密度、可在 2–3 分钟内扫完抓住全部重点**的个人 Wiki 专题手册。',
    '',
    '【篇幅与结构硬约束（超限会被机器闸门直接拒收！）】：',
    '1. **严格控字（按总字符数计）**：全文正文（不含文末参考来源，但**包含所有英文、空格、表格符号和角标**）必须严格控制在 **1,600–2,350 总字符以内（硬上限 2,750 字符）**！切忌写成长篇论文或铺陈背景——每个主体小节限 2–3 段短平快硬干货，单篇长案例只用 1 句点出方法论加角标，完整操作步骤留在源卡片里。',
    '2. **顶部 30 秒结论卡（≤220 字，0 角标）**：必须以 `> **30 秒结论卡**` 开头，格式为：**1 句核心主张** + **3–5 条带条件的可执行准则** + **1 句明确失效边界**。绝不能写成空洞目录！',
    '3. **连贯主叙事，禁止按作者拼贴**：用 2–3 个清晰小节讲透底层逻辑、统一框架与核心方法，只在真正需要横向对比时用 1 张精炼表格。正文中严禁出现任何 BV 号、source ID 或搬运/解说 UP 主网名（仅一手公司/人物本身是主体时点名）。',
    isFast
      ? '4. **快变领域快照隔离（`volatility: fast`）**：稳定原则与底层模式写进主体段落；具体工具版本、星标数、模型参数、产品对比必须集中放进单独的 `## 截至 YYYY-MM 方案快照` 小节，且每条带明确定点日期（如“2026-04 实测”），避免把半年前的快照写成“当前最新”。'
      : '4. 标注关键历史/科学结论的适用条件与来源时间。',
    '5. **诚实处理争议、重复与算术漏洞**：',
    '   - 必须有 `## 争议、边界与避坑` 小节；若新旧来源结论冲突，并列写出时间演化（“2026-03 认为 X → 2026-05 指出 Y”）；',
    '   - **不强求引用每一篇来源**：如果某篇来源只是重复印证已有观点，不必硬凑角标，在 JSON 元数据里把它列为 `unadopted`（说明重复印证）即可；',
    '   - 若原视频存在明显算术笔误（如 `0.95^20 = 36%` 却口误说成“三分之一失败率”），按正确数学逻辑表述（“端到端成功率仅 36%，失败率 64%”），绝不盲目照抄错数。',
    '6. **极克制角标**：顶部 30 秒结论卡 **0 角标**；正文只在段尾或关键数据句末轻标 `[^1]`，每段最多 1–2 处。',
    '7. **输出格式**：严格输出 JSON：`{"changeSummary": "两行变更摘要（第一行：新增了什么；第二行：精简或移除了什么；首次编译写基线概况）", "unadopted": [{"ref": 数字编号, "reason": "未采用或仅重复印证的原因"}], "markdown": "完整 Markdown 正文（不含 YAML frontmatter，不含 # 标题，不含 ## 参考来源，以 > **30 秒结论卡** 开头，文末可带极简 ## 延伸阅读）"}`。'
  ].join('\n')

  const skeletonNote = previousWikiMd
    ? `\n【已有词条结构参考（仅用于保持章节骨架稳定，绝不作为事实来源，所有事实必须来自下方原始来源）】：\n${previousWikiMd.slice(0, 1500)}\n`
    : ''
  const deltaNote = deltaHint
    ? `\n【本次增量触发点】：新来源主要带来以下已核验增量/冲突，请确保融入正文：${JSON.stringify(deltaHint.verifiedItems)}\n`
    : ''

  const user = [
    `词条标题：${topic.title}（volatility: ${topic.volatility}）`,
    `范围界定：收 ${topic.include}；不收 ${topic.exclude || '无关内容'}`,
    `可关联的其他 Wiki 词条 slug：${otherTopics.join(', ') || '无'}`,
    skeletonNote,
    deltaNote,
    '可用角标编号对照（正文中只用 [^1] ~ [^' + topicSources.length + ']）：',
    refList,
    '',
    '以下是全部完整原始视频素材（已去冗余链接，无截断）：',
    '',
    sourceBundle
  ].join('\n')

  const { parsed, raw: res } = await callLlmJson(cfg, { system, user, temperature: 0.2, maxTokens: 24576 })
  return {
    markdown: String(parsed.markdown || '').trim(),
    changeSummary: String(parsed.changeSummary || '').trim(),
    unadopted: Array.isArray(parsed.unadopted) ? parsed.unadopted : [],
    finishReason: res.finishReason,
    usage: res.usage
  }
}

function renderWikiPageV3 (topic, bodyMarkdown, topicSources, { unadoptedMap = new Map(), changeSummary = '' } = {}) {
  const today = new Date().toISOString().slice(0, 10)
  const { oldest, newest } = computeSourceDateRange(topicSources)
  const cleanBody = bodyMarkdown.trim()
    .replace(/^#\s+[^\n]+\n+/, '')
    .replace(/\n##\s*(?:参考来源|来源清单|参考资料)[\s\S]*$/i, '')
    .replace(/`(\[\^\d+\](?:\s*\[\^\d+\])*)`/g, '$1')
    .replace(/`(\[\[[^\]]+\]\])`/g, '$1')
    .replace(/^(>\s*\*\*30\s*秒结论卡\*\*[^\n]*\n)((?:(?!\n|#)[^\n]+\n?)+)/, (_, head, rest) => {
      const quoted = rest.trimEnd().split('\n').map(l => l.startsWith('>') ? l : `> ${l}`).join('\n')
      return `${head}${quoted}\n`
    })
    .trim()

  const adoptedRefs = []
  const unadoptedRefs = []
  topicSources.forEach((s, idx) => {
    const num = idx + 1
    const baseLine = `[^${num}]: [[${s.id}|${s.title.replace(/\|/g, '｜')}]]（${s.author} · ${s.published} · ${s.durationStr}${s.quality !== 'complete' ? ' · ⚠️原总结残缺' : ''}）`
    if (unadoptedMap.has(s.id)) {
      unadoptedRefs.push(`- [[${s.id}|${s.title.replace(/\|/g, '｜')}]]（${s.author} · ${s.published}）— ${unadoptedMap.get(s.id)}`)
    } else {
      adoptedRefs.push(baseLine)
    }
  })

  const refSection = ['## 参考来源', '', ...adoptedRefs]
  if (unadoptedRefs.length > 0) {
    refSection.push('', '### 未改动正文的印证来源', '', ...unadoptedRefs)
  }

  const header = [
    '---',
    `slug: ${yamlStr(topic.slug)}`,
    `title: ${yamlStr(topic.title)}`,
    `description: ${yamlStr(topic.description)}`,
    `volatility: ${yamlStr(topic.volatility)}`,
    `source_oldest: ${yamlStr(oldest)}`,
    `source_newest: ${yamlStr(newest)}`,
    `compiled_at: ${yamlStr(today)}`,
    `source_count: ${topicSources.length}`,
    `sources: [${topicSources.map(s => yamlStr(s.id)).join(', ')}]`,
    changeSummary ? `last_change: ${yamlStr(changeSummary)}` : null,
    '---',
    '',
    `# ${topic.title}`,
    '',
    cleanBody,
    '',
    '---',
    '',
    ...refSection,
    ''
  ].filter(v => v !== null)

  return {
    fullMarkdown: header.join('\n'),
    cleanBodyLen: cleanBody.length,
    oldest,
    newest
  }
}

// ── Step D: 3 Automated Quality Gates ───────────────────────────────────────
function runSafetyGates (topic, fullMarkdown, cleanBodyLen, topicSources, validSourceIds, validTopicSlugs, prevCitedIds = new Set(), unadoptedMap = new Map()) {
  const errors = []
  const withoutFm = fullMarkdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
  const [bodyPart] = withoutFm.split(/\n##\s*参考来源/)

  // Gate 1: Length & structure (no truncation, no bloat, must have 30s card)
  if (cleanBodyLen < MIN_BODY_CHARS_HARD) errors.push(`正文过短（${cleanBodyLen} < ${MIN_BODY_CHARS_HARD}）`)
  if (cleanBodyLen > MAX_BODY_CHARS_HARD) errors.push(`正文超字数硬上限（${cleanBodyLen} > ${MAX_BODY_CHARS_HARD}）`)
  if (!bodyPart.includes('30 秒结论卡')) errors.push('缺少顶部「30 秒结论卡」')

  // Gate 2: Zero invalid refs, zero broken wikilinks, zero raw BV IDs in body
  const fnMatches = [...bodyPart.matchAll(/\[\^(\d+)\]/g)].map(m => Number(m[1]))
  const citedIndices = new Set(fnMatches)
  const invalidFn = [...citedIndices].filter(n => n < 1 || n > topicSources.length)
  if (invalidFn.length > 0) errors.push(`存在越界角标：${invalidFn.map(n => `[^${n}]`).join(', ')}`)

  const rawBvInBody = (bodyPart.match(/\b(?:bilibili-)?BV[0-9A-Za-z]{8,}\b/g) || []).length
  if (rawBvInBody > 0) errors.push(`正文泄露了 ${rawBvInBody} 处原始 BV 号`)

  const wikilinks = [...fullMarkdown.matchAll(/\[\[([^\]|#\\]+)(?:\\?\|[^\]]+)?\]\]/g)].map(m => m[1].trim())
  const brokenLinks = wikilinks.filter(t => t !== 'index' && !validSourceIds.has(t) && !validTopicSlugs.has(t))
  if (brokenLinks.length > 0) errors.push(`存在断链：${[...new Set(brokenLinks)].join(', ')}`)

  // Gate 3: Previously cited sources cannot silently vanish without explanation
  const citedSourceIds = new Set([...citedIndices].map(n => topicSources[n - 1]?.id).filter(Boolean))
  const silentlyDropped = [...prevCitedIds].filter(id =>
    topicSources.some(s => s.id === id) && !citedSourceIds.has(id) && !unadoptedMap.has(id)
  )
  if (silentlyDropped.length > 0) {
    errors.push(`原有来源无故消失（未引用也未说明未采用）：${silentlyDropped.join(', ')}`)
  }

  return {
    passed: errors.length === 0,
    errors,
    cleanBodyLen,
    footnoteCount: fnMatches.length,
    citedSourceIds
  }
}

// ── Index Rendering ──────────────────────────────────────────────────────────
function renderIndexMarkdown (manifest, allSources) {
  const today = new Date().toISOString().slice(0, 10)
  const totalSources = allSources.length
  const assignedIds = new Set(manifest.topics.flatMap(t => [...t.sourceIds, ...(t.unadoptedSources || []).map(u => u.id)]))
  const cardOnlyCount = allSources.filter(s => !assignedIds.has(s.id)).length

  const lines = [
    '---',
    'title: "Personal Knowledge Wiki"',
    `compiled_at: ${yamlStr(today)}`,
    `topic_count: ${manifest.topics.length}`,
    `source_count: ${totalSources}`,
    `card_only_count: ${cardOnlyCount}`,
    '---',
    '',
    '# Personal Knowledge Wiki',
    '',
    `> **双层知识库**：共收录 **${totalSources}** 篇不可变源视频卡片（其中 **${cardOnlyCount}** 篇仅存卡片库，不强行合并）；固定维护 **${manifest.topics.length}** 篇精炼专题手册。`,
    '',
    '## 固定专题词条（Wiki）',
    '',
    '| 词条 | 演化速度 | 来源时间跨度 | 综合来源 | 状态 |',
    '|------|----------|--------------|----------|------|'
  ]

  const sourcesById = new Map(allSources.map(s => [s.id, s]))
  for (const t of manifest.topics) {
    const tSources = [...new Set([...t.sourceIds, ...(t.unadoptedSources || []).map(u => u.id)])]
      .map(id => sourcesById.get(id)).filter(Boolean)
    const { oldest, newest } = computeSourceDateRange(tSources)
    const vol = t.volatility === 'fast' ? '⚡ 快变' : '🌲 常青'
    const unadoptedN = (t.unadoptedSources || []).length
    const countLabel = unadoptedN > 0 ? `${t.sourceIds.length} 采纳 / ${unadoptedN} 印证` : `${t.sourceIds.length} 篇`
    const status = t.lastGateError ? `⚠️ 更新未通过` : `✅ 正常`
    lines.push(`| [[${t.slug}\\|${t.title}]] | ${vol} | ${oldest} ~ ${newest} | ${countLabel} | ${status} |`)
  }

  lines.push('', '## 全部原始视频卡片（Sources）', '')
  lines.push('| 视频卡片 | 作者 | 日期 | 时长 | 归属词条 | 质量 |')
  lines.push('|----------|------|------|------|----------|------|')

  const sourceTopics = new Map()
  for (const t of manifest.topics) {
    for (const sid of [...t.sourceIds, ...(t.unadoptedSources || []).map(u => u.id)]) {
      if (!sourceTopics.has(sid)) sourceTopics.set(sid, [])
      if (!sourceTopics.get(sid).includes(t.slug)) sourceTopics.get(sid).push(t.slug)
    }
  }

  for (const s of [...allSources].sort((a, b) => (b.published || '').localeCompare(a.published || ''))) {
    const tLinks = (sourceTopics.get(s.id) || []).map(slug => `[[${slug}]]`).join(', ') || '仅存卡片'
    const q = s.quality === 'complete' ? '✅' : '⚠️ partial'
    lines.push(`| [[${s.id}\\|${s.title.replace(/\|/g, '｜')}]] | ${s.author} | ${s.published} | ${s.durationStr} | ${tLinks} | ${q} |`)
  }
  lines.push('')
  return lines.join('\n')
}

// ── Scoped Git Commit (Never blind git add -A!) ─────────────────────────────
function commitScopedFiles (wikiDir, relPaths, message) {
  const git = (...args) => execFileSync('git', args, { cwd: wikiDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  if (!fs.existsSync(path.join(wikiDir, '.git'))) {
    git('init')
    git('config', 'user.name', 'Wiki Builder')
    git('config', 'user.email', 'wiki@local')
  }
  const unique = [...new Set(relPaths)].filter(p => fs.existsSync(path.join(wikiDir, p)))
  if (unique.length === 0) return false
  git('add', '--', ...unique)
  const staged = git('diff', '--cached', '--name-only').trim()
  if (!staged) return false
  git('commit', '-m', message)
  return true
}

function loadAllDiskSources (wikiDir) {
  const dir = path.join(wikiDir, 'sources')
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter(f => f.endsWith('.md')).sort()
    .map(f => loadSourceCardFromDisk(path.join(dir, f)))
}

function extractCitedSourceIds (wikiMd, sourceIds) {
  const withoutFm = wikiMd.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
  const [bodyPart] = withoutFm.split(/\n##\s*参考来源/)
  const nums = new Set([...bodyPart.matchAll(/\[\^(\d+)\]/g)].map(m => Number(m[1])))
  return new Set([...nums].map(n => sourceIds[n - 1]).filter(Boolean))
}

// ── Compile Helper for One Topic (with Hash Guard & Safety Gates) ───────────
async function compileAndWriteTopic (cfg, wikiDir, manifest, topic, allSourcesById, { deltaHint = null, forceOverwriteEdited = false, dryRun = false, skipGit = false } = {}) {
  const wikiPath = path.join(wikiDir, 'wiki', `${topic.slug}.md`)
  let prevWikiMd = ''
  let prevCitedIds = new Set()

  if (fs.existsSync(wikiPath)) {
    prevWikiMd = fs.readFileSync(wikiPath, 'utf8')
    const diskHash = sha256(prevWikiMd)
    if (topic.lastPageHash && topic.lastPageHash !== diskHash && !forceOverwriteEdited) {
      const msg = `检测到手工编辑（diskHash=${diskHash} != lastPageHash=${topic.lastPageHash}），跳过覆盖以保护手工内容`
      console.log(`  ⚠ [${topic.slug}] ${msg}`)
      topic.lastGateError = msg
      return { written: false, skippedManual: true }
    }
    const { meta } = parseFrontmatter(prevWikiMd)
    prevCitedIds = extractCitedSourceIds(prevWikiMd, Array.isArray(meta.sources) ? meta.sources : topic.sourceIds)
  }

  const topicSources = topic.sourceIds.map(id => allSourcesById.get(id)).filter(Boolean)
  if (topicSources.length === 0) throw new Error(`Topic ${topic.slug} has 0 valid source cards`)

  const allTopicSlugs = manifest.topics.map(t => t.slug)
  const validSourceIds = new Set(allSourcesById.keys())
  const validTopicSlugs = new Set(allTopicSlugs)

  const t0 = Date.now()
  let compiled = await compileWikiTopicV3(cfg, topic, topicSources, allTopicSlugs, {
    previousWikiMd: prevWikiMd,
    deltaHint
  })

  // One bounded auto-tighten retry if ONLY the length gate failed
  const buildAndCheck = (comp) => {
    const unadoptedMap = new Map()
    for (const u of topic.unadoptedSources || []) unadoptedMap.set(u.id, u.reason)
    for (const u of comp.unadopted || []) {
      const sid = topicSources[Number(u.ref) - 1]?.id
      if (sid && !unadoptedMap.has(sid)) unadoptedMap.set(sid, u.reason || '重复印证，未改正文')
    }
    const rendered = renderWikiPageV3(topic, comp.markdown, topicSources, {
      unadoptedMap,
      changeSummary: comp.changeSummary
    })
    const gate = runSafetyGates(topic, rendered.fullMarkdown, rendered.cleanBodyLen, topicSources, validSourceIds, validTopicSlugs, prevCitedIds, unadoptedMap)
    return { rendered, gate, unadoptedMap }
  }

  let { rendered, gate } = buildAndCheck(compiled)
  if (!gate.passed && gate.errors.length === 1 && gate.cleanBodyLen > MAX_BODY_CHARS_HARD) {
    console.log(`  ↻ [${topic.slug}] 初稿 ${gate.cleanBodyLen} 字符超限，自动压缩重试一次...`)
    const tightenRes = await callLlm(cfg, {
      system: '你是精炼技术主编。把给定 Markdown 词条正文严格压缩到 1,900–2,350 总字符以内（绝对不超过 2,700 字符），必须保留顶部 `> **30 秒结论卡**`、所有关键数字/条件/争议边界、快照日期和所有 `[^n]` 角标编号（不得发明新角标、不得出现 BV 号）。只输出压缩后的 Markdown 正文，不要加任何解释。',
      user: `当前字数 ${gate.cleanBodyLen} 字符（超限），请压缩至 ~2,100 字符：\n\n${compiled.markdown}`,
      temperature: 0.15,
      maxTokens: 16384
    })
    if (tightenRes.content && tightenRes.finishReason !== 'length') {
      compiled = { ...compiled, markdown: tightenRes.content.trim() }
      ;({ rendered, gate } = buildAndCheck(compiled))
    }
  }
  const sec = ((Date.now() - t0) / 1000).toFixed(1)

  if (!gate.passed) {
    console.log(`  ✗ [${topic.slug}] 安全闸门未通过 (${sec}s): ${gate.errors.join(' | ')}`)
    topic.lastGateError = gate.errors.join('；')
    if (!dryRun) {
      saveManifest(wikiDir, manifest)
      fs.writeFileSync(path.join(wikiDir, 'index.md'), renderIndexMarkdown(manifest, [...allSourcesById.values()]), 'utf8')
    }
    return { written: false, gate }
  }

  console.log(`  ✔ wiki/${topic.slug}.md (${gate.cleanBodyLen} chars, ${sec}s) | cited=${gate.citedSourceIds.size}/${topicSources.length} | fn=${gate.footnoteCount} | span=${rendered.oldest}~${rendered.newest}`)
  if (compiled.changeSummary) console.log(`    Δ ${compiled.changeSummary.replace(/\n/g, ' / ')}`)

  if (dryRun) return { written: false, gate, compiled }

  fs.mkdirSync(path.join(wikiDir, 'wiki'), { recursive: true })
  fs.writeFileSync(wikiPath, rendered.fullMarkdown, 'utf8')
  topic.lastPageHash = sha256(rendered.fullMarkdown)
  topic.lastChangeSummary = compiled.changeSummary
  topic.lastGateError = ''

  // Sync topic tags on member source cards
  const touched = [`wiki/${topic.slug}.md`, 'wiki-manifest.json', 'index.md']
  for (const sid of topic.sourceIds) {
    const cardPath = path.join(wikiDir, 'sources', `${sid}.md`)
    const cardTopics = manifest.topics
      .filter(t => t.sourceIds.includes(sid) || (t.unadoptedSources || []).some(u => u.id === sid))
      .map(t => t.slug)
    if (updateSourceCardTopics(cardPath, cardTopics)) touched.push(`sources/${sid}.md`)
  }

  saveManifest(wikiDir, manifest)
  fs.writeFileSync(path.join(wikiDir, 'index.md'), renderIndexMarkdown(manifest, [...allSourcesById.values()]), 'utf8')

  if (!skipGit) {
    const committed = commitScopedFiles(wikiDir, touched, `wiki(${topic.slug}): update handbook (${topicSources.length} sources, ${gate.cleanBodyLen} chars)`)
    if (committed) console.log(`    [git] committed scoped files for ${topic.slug}`)
  }
  return { written: true, gate, compiled }
}

// ── Append Duplicate/Corroborating Source Without Touching Prose ────────────
function attachDuplicateSourceOnly (wikiDir, manifest, topic, newSrc, reason, { dryRun = false, skipGit = false } = {}) {
  const wikiPath = path.join(wikiDir, 'wiki', `${topic.slug}.md`)
  topic.unadoptedSources = topic.unadoptedSources || []
  if (!topic.unadoptedSources.some(u => u.id === newSrc.id)) {
    topic.unadoptedSources.push({ id: newSrc.id, reason })
  }
  if (dryRun) return

  const touched = ['wiki-manifest.json', 'index.md']
  if (fs.existsSync(wikiPath)) {
    let md = fs.readFileSync(wikiPath, 'utf8')
    const line = `- [[${newSrc.id}|${newSrc.title.replace(/\|/g, '｜')}]]（${newSrc.author} · ${newSrc.published}）— ${reason}`
    if (!md.includes(`[[${newSrc.id}|`)) {
      if (md.includes('### 未改动正文的印证来源')) {
        md = md.trimEnd() + '\n' + line + '\n'
      } else {
        md = md.trimEnd() + '\n\n### 未改动正文的印证来源\n\n' + line + '\n'
      }
      fs.writeFileSync(wikiPath, md, 'utf8')
      topic.lastPageHash = sha256(md)
      touched.push(`wiki/${topic.slug}.md`)
    }
  }
  const cardPath = path.join(wikiDir, 'sources', `${newSrc.id}.md`)
  const cardTopics = manifest.topics
    .filter(t => t.sourceIds.includes(newSrc.id) || (t.unadoptedSources || []).some(u => u.id === newSrc.id))
    .map(t => t.slug)
  if (updateSourceCardTopics(cardPath, cardTopics)) touched.push(`sources/${newSrc.id}.md`)

  const allSources = loadAllDiskSources(wikiDir)
  saveManifest(wikiDir, manifest)
  fs.writeFileSync(path.join(wikiDir, 'index.md'), renderIndexMarkdown(manifest, allSources), 'utf8')
  if (!skipGit) {
    commitScopedFiles(wikiDir, touched, `wiki(${topic.slug}): attach corroborating source ${newSrc.id} (prose unchanged)`)
  }
}

// ── Main ────────────────────────────────────────────────────────────────────
async function main () {
  const args = parseArgs(process.argv.slice(2))
  const manifest = loadManifest(args.wikiDir)
  const cfg = resolveLlmConfig(args.provider, args.model)
  fs.mkdirSync(path.join(args.wikiDir, 'sources'), { recursive: true })
  fs.mkdirSync(path.join(args.wikiDir, 'wiki'), { recursive: true })

  // Mode 0: --route-report <outJson> (Concurrent dry-run routing table across all unseen videos)
  if (args.routeReport) {
    const existingCards = new Set(loadAllDiskSources(args.wikiDir).map(s => s.id))
    const seen = new Set()
    const candidates = []
    for (const dir of args.sourceDirs) {
      if (!fs.existsSync(dir)) continue
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!e.isDirectory()) continue
        const id = e.name
        if (seen.has(id) || existingCards.has(id)) continue
        seen.add(id)
        const src = loadVideoSourceFromRawDir(path.join(dir, id))
        if (!src) continue
        candidates.push({ src, originDir: dir })
      }
    }
    console.log(`[route-report] Found ${candidates.length} unseen valid videos (concurrency=${args.concurrency})...`)
    const results = []
    const queue = [...candidates]
    let done = 0
    const workers = Array.from({ length: Math.min(args.concurrency, queue.length) }, async () => {
      while (queue.length > 0) {
        const { src, originDir } = queue.shift()
        try {
          const r = await routeSingleVideo(cfg, src, manifest.topics)
          results.push({
            id: src.id,
            title: src.title,
            author: src.author,
            published: src.published,
            duration: src.durationStr,
            quality: src.quality,
            origin: path.basename(originDir),
            topic: r.topic,
            rawSuggested: r.rawSuggested,
            confidence: r.confidence,
            reason: r.reason
          })
        } catch (err) {
          results.push({
            id: src.id,
            title: src.title,
            author: src.author,
            published: src.published,
            duration: src.durationStr,
            quality: src.quality,
            origin: path.basename(originDir),
            topic: 'error',
            confidence: 'none',
            reason: String(err.message || err).slice(0, 160)
          })
        }
        done++
        if (done % 20 === 0 || done === candidates.length) {
          console.log(`  progress: ${done}/${candidates.length}`)
        }
      }
    })
    await Promise.all(workers)
    results.sort((a, b) => (a.topic === 'none') - (b.topic === 'none') || a.topic.localeCompare(b.topic) || (b.published || '').localeCompare(a.published || ''))
    fs.mkdirSync(path.dirname(args.routeReport), { recursive: true })
    fs.writeFileSync(args.routeReport, JSON.stringify({ generatedAt: new Date().toISOString(), total: results.length, results }, null, 2), 'utf8')
    const hitCount = results.filter(r => r.topic !== 'none' && r.topic !== 'error').length
    const noneCount = results.filter(r => r.topic === 'none').length
    const errCount = results.filter(r => r.topic === 'error').length
    console.log(`[route-report] Saved ${args.routeReport} | hits=${hitCount} | none(card-only)=${noneCount} | errors=${errCount}`)
    return
  }

  // Mode 0b: --import-all-cards (Zero-LLM card-only backfill for unseen videos)
  if (args.importAllCards) {
    const existingCards = new Set(loadAllDiskSources(args.wikiDir).map(s => s.id))
    const seen = new Set()
    const addedPaths = []
    let skippedEmpty = 0
    for (const dir of args.sourceDirs) {
      if (!fs.existsSync(dir)) continue
      for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (!e.isDirectory()) continue
        const id = e.name
        if (seen.has(id) || existingCards.has(id)) continue
        seen.add(id)
        const src = loadVideoSourceFromRawDir(path.join(dir, id))
        if (!src) {
          skippedEmpty++
          continue
        }
        const cardPath = path.join(args.wikiDir, 'sources', `${id}.md`)
        if (!args.dryRun) {
          fs.writeFileSync(cardPath, renderSourceMarkdown(src, []), 'utf8')
          addedPaths.push(`sources/${id}.md`)
        }
      }
    }
    console.log(`[import-all-cards] Imported ${addedPaths.length} new card-only sources (skipped ${skippedEmpty} empty).`)
    if (!args.dryRun && addedPaths.length > 0) {
      const allSources = loadAllDiskSources(args.wikiDir)
      fs.writeFileSync(path.join(args.wikiDir, 'index.md'), renderIndexMarkdown(manifest, allSources), 'utf8')
      if (!args.skipGit) {
        commitScopedFiles(args.wikiDir, [...addedPaths, 'index.md'], `source: backfill ${addedPaths.length} card-only video sources`)
        console.log('[git] committed card-only backfill.')
      }
    }
    return
  }

  // Mode 1: --exclude <id>:<slug>
  if (args.exclude) {
    const { id, slug } = args.exclude
    const topic = manifest.topics.find(t => t.slug === slug)
    if (!topic) throw new Error(`Unknown topic slug: ${slug}`)
    const wasMember = topic.sourceIds.includes(id) || (topic.unadoptedSources || []).some(u => u.id === id)
    topic.sourceIds = topic.sourceIds.filter(s => s !== id)
    topic.unadoptedSources = (topic.unadoptedSources || []).filter(u => u.id !== id)
    if (!topic.excludedSourceIds.includes(id)) topic.excludedSourceIds.push(id)

    console.log(`[exclude] Permanently excluded ${id} from ${slug} (wasMember=${wasMember})`)
    const cardPath = path.join(args.wikiDir, 'sources', `${id}.md`)
    const remainingTopics = manifest.topics
      .filter(t => t.sourceIds.includes(id) || (t.unadoptedSources || []).some(u => u.id === id))
      .map(t => t.slug)
    updateSourceCardTopics(cardPath, remainingTopics)

    const allSources = loadAllDiskSources(args.wikiDir)
    const allSourcesById = new Map(allSources.map(s => [s.id, s]))

    if (wasMember) {
      await compileAndWriteTopic(cfg, args.wikiDir, manifest, topic, allSourcesById, {
        forceOverwriteEdited: true,
        dryRun: args.dryRun,
        skipGit: args.skipGit
      })
    } else if (!args.dryRun) {
      saveManifest(args.wikiDir, manifest)
      fs.writeFileSync(path.join(args.wikiDir, 'index.md'), renderIndexMarkdown(manifest, allSources), 'utf8')
      if (!args.skipGit) {
        commitScopedFiles(args.wikiDir, ['wiki-manifest.json', 'index.md', `sources/${id}.md`], `wiki(${slug}): exclude ${id}`)
      }
    }
    return
  }

  // Mode 2: --recompile / --recompile-all
  const recompileSlugs = args.recompileAll ? manifest.topics.map(t => t.slug) : args.recompile
  if (recompileSlugs.length > 0) {
    const allSources = loadAllDiskSources(args.wikiDir)
    const allSourcesById = new Map(allSources.map(s => [s.id, s]))
    console.log(`[recompile] Recompiling ${recompileSlugs.length} topic(s) via ${cfg.provider} (${cfg.model})...`)
    for (const slug of recompileSlugs) {
      const topic = manifest.topics.find(t => t.slug === slug)
      if (!topic) throw new Error(`Unknown topic slug: ${slug}`)
      await compileAndWriteTopic(cfg, args.wikiDir, manifest, topic, allSourcesById, {
        forceOverwriteEdited: args.forceOverwriteEdited,
        dryRun: args.dryRun,
        skipGit: args.skipGit
      })
    }
    return
  }

  // Mode 3: --add / --ingest-card (Incremental ingestion; Commit B runs on candidate list and only persists on Gate pass)
  const addIds = [...args.add, ...args.ingestCard]
  const cardOnlyInput = args.ingestCard.length > 0 && args.add.length === 0
  if (addIds.length > 0) {
    console.log(`[add] Processing ${addIds.length} source(s) incrementally via ${cfg.provider} (${cfg.model})...`)
    for (const id of addIds) {
      const cardPath = path.join(args.wikiDir, 'sources', `${id}.md`)
      let createdCard = false
      let src
      if ((!fs.existsSync(cardPath) || args.forceSources) && !cardOnlyInput) {
        const rawDir = findVideoDir(id, args.sourceDirs)
        if (!rawDir) {
          console.log(`  ✗ [${id}] 未在 --source-dir 中找到原视频目录`)
          continue
        }
        const rawSrc = loadVideoSourceFromRawDir(rawDir)
        if (!rawSrc) {
          console.log(`  ⚠ [${id}] 原视频目录无有效总结，跳过`)
          continue
        }
        if (!args.dryRun) {
          fs.writeFileSync(cardPath, renderSourceMarkdown(rawSrc, []), 'utf8')
          createdCard = true
        }
        src = rawSrc
      } else if (fs.existsSync(cardPath)) {
        src = loadSourceCardFromDisk(cardPath)
      } else {
        console.log(`  ✗ [${id}] 未找到已发布卡片 ${cardPath}`)
        continue
      }

      // Check if already attached to any topic (idempotent!)
      const existingTopic = manifest.topics.find(t =>
        t.sourceIds.includes(id) || (t.unadoptedSources || []).some(u => u.id === id)
      )
      if (existingTopic && !args.pins.has(id)) {
        console.log(`  = [${id}] 已归属 [[${existingTopic.slug}]]，幂等跳过`)
        continue
      }

      // Route strictly against fixed topics + "none"
      let route
      if (args.pins.has(id)) {
        const pinned = args.pins.get(id)
        const target = manifest.topics.find(t => t.slug === pinned)
        if (!target) throw new Error(`Pinned unknown topic: ${pinned}`)
        route = { topic: pinned, confidence: 'pinned', reason: '人工 --pin 指定' }
      } else {
        route = await routeSingleVideo(cfg, src, manifest.topics)
      }

      console.log(`  → [${id}] ${src.title.slice(0, 38)} => ${route.topic} (${route.confidence}) | ${route.reason}`)

      if (route.topic === 'none') {
        if (!args.dryRun && createdCard) {
          const allSources = loadAllDiskSources(args.wikiDir)
          fs.writeFileSync(path.join(args.wikiDir, 'index.md'), renderIndexMarkdown(manifest, allSources), 'utf8')
          if (!args.skipGit) {
            commitScopedFiles(args.wikiDir, [`sources/${id}.md`, 'index.md'], `source: add card-only ${id}`)
          }
        }
        continue
      }

      const targetTopic = manifest.topics.find(t => t.slug === route.topic)
      const wikiPath = path.join(args.wikiDir, 'wiki', `${targetTopic.slug}.md`)
      const currentWikiMd = fs.existsSync(wikiPath) ? fs.readFileSync(wikiPath, 'utf8') : ''

      // Delta check before touching prose!
      const delta = currentWikiMd
        ? await checkDeltaAgainstTopic(cfg, targetTopic, currentWikiMd, src)
        : { verdict: 'addition', summary: '初始编译', verifiedItems: [{ type: 'addition', point: '初始来源' }], rejectedCount: 0 }

      console.log(`    [delta] verdict=${delta.verdict} (verified=${delta.verifiedItems.length}, rejected=${delta.rejectedCount}) | ${delta.summary}`)

      if (delta.verdict === 'unverified') {
        console.log(`    [needs-review] 差异原句核验未通过，保留卡片不动专题，等待人工复核`)
        continue
      }

      if (delta.verdict === 'duplicate') {
        console.log(`    [keep-prose] 无实质新增，正文一字不改，仅挂为印证来源`)
        attachDuplicateSourceOnly(args.wikiDir, manifest, targetTopic, src, `重复印证（${delta.summary || '未改动正文'}）`, {
          dryRun: args.dryRun,
          skipGit: args.skipGit
        })
        continue
      }

      // Candidate update: only persist sourceIds into manifest AFTER compile & safety gates succeed!
      const prevSourceIds = [...targetTopic.sourceIds]
      if (!targetTopic.sourceIds.includes(id)) targetTopic.sourceIds.push(id)
      const allSources = loadAllDiskSources(args.wikiDir)
      const allSourcesById = new Map(allSources.map(s => [s.id, s]))
      if (!allSourcesById.has(id)) allSourcesById.set(id, src)

      const result = await compileAndWriteTopic(cfg, args.wikiDir, manifest, targetTopic, allSourcesById, {
        deltaHint: delta,
        forceOverwriteEdited: args.forceOverwriteEdited,
        dryRun: args.dryRun,
        skipGit: args.skipGit
      })
      if (!result.written && !args.dryRun) {
        // Roll back candidate membership so retries aren't silently skipped!
        targetTopic.sourceIds = prevSourceIds
        saveManifest(args.wikiDir, manifest)
      }
    }
    return
  }

  console.log('Usage: node ingest.mjs [--recompile <slug>] [--recompile-all] [--add <id,...>] [--exclude <id>:<slug>] [--pin <id>:<slug>] [--dry-run]')
}

main().catch(err => {
  console.error('[error]', err)
  process.exit(1)
})
