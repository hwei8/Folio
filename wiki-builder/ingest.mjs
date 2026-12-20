#!/usr/bin/env node
// Personal Markdown Wiki Builder (Day 0 Prototype)
// Turns video-summarizer outputs into an Obsidian-compatible, git-versioned Markdown Wiki:
//   my-wiki/
//     index.md          — Topic directory + full source index
//     sources/<id>.md   — Immutable single-video cards (YAML frontmatter + timestamps + full summary)
//     wiki/<topic>.md   — Cross-cited, deduplicated topic articles with mandatory [[source]] links

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

// ── CLI Args ─────────────────────────────────────────────────────────────────
function parseArgs (argv) {
  const args = {
    sourceDir: '/home/he/Project/video-summarizer/output',
    wikiDir: path.join(ROOT_DIR, 'my-wiki'),
    only: null,
    forceSources: false,
    skipCompile: false,
    skipGit: false,
    provider: process.env.LLM_PROVIDER || '',
    model: process.env.LLM_MODEL || '',
    topicMap: ''
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--source-dir') args.sourceDir = path.resolve(argv[++i])
    else if (a === '--wiki-dir') args.wikiDir = path.resolve(argv[++i])
    else if (a === '--only') args.only = argv[++i].split(',').map(s => s.trim()).filter(Boolean)
    else if (a === '--force-sources') args.forceSources = true
    else if (a === '--skip-compile') args.skipCompile = true
    else if (a === '--skip-git') args.skipGit = true
    else if (a === '--provider') args.provider = argv[++i]
    else if (a === '--model') args.model = argv[++i]
    else if (a === '--topic-map') args.topicMap = path.resolve(argv[++i])
  }
  return args
}

// ── LLM Config (reuses local secrets without hardcoding) ────────────────────
function readFileTrim (p) {
  try {
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : ''
  } catch {
    return ''
  }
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
      model: preferredModel || process.env.LLM_MODEL || 'google/gemini-2.5-flash'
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
      'X-Title': 'Personal Markdown Wiki Builder'
    },
    body: JSON.stringify(body)
  })
  const text = await resp.text()
  if (!resp.ok) {
    throw new Error(`LLM HTTP ${resp.status}: ${text.slice(0, 400)}`)
  }
  const data = JSON.parse(text)
  const choice = data?.choices?.[0]
  const content = (choice?.message?.content || '').trim()
  const finishReason = choice?.finish_reason || ''
  return {
    content,
    finishReason,
    usage: data?.usage || null
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────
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
  if (id.startsWith('bilibili-')) {
    const bv = id.slice('bilibili-'.length)
    return `https://www.bilibili.com/video/${bv}/`
  }
  if (id.startsWith('youtube-')) {
    const yt = id.slice('youtube-'.length)
    return `https://www.youtube.com/watch?v=${yt}`
  }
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
  const s = String(v ?? '').replace(/\r?\n/g, ' ').trim()
  return JSON.stringify(s)
}

function readJsonSafe (p) {
  try {
    return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null
  } catch {
    return null
  }
}

function cleanArticleBody (rawArticle) {
  if (!rawArticle) return ''
  // Strip top title/Source/Duration/--- header if generated by vid-summarizer
  let body = rawArticle.replace(/^\uFEFF/, '').trim()
  body = body.replace(/^#\s+[^\n]+\n+/, '')
  body = body.replace(/^\*\*Source:\*\*[^\n]+\n+/m, '')
  body = body.replace(/^\*\*Duration:\*\*[^\n]+\n+/m, '')
  body = body.replace(/^---\s*\n+/, '')
  return body.trim()
}

// ── Step 1: Deterministic Import into Immutable sources/<id>.md ──────────────
function loadVideoSource (dirPath) {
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

  // Choose best available human-readable body
  let body = cleanedArticle.length >= detailedSummary.length ? cleanedArticle : detailedSummary
  let quality = 'complete'
  const qualityNotes = []

  if (!body && !tldr && keyTopics.length === 0) {
    return null // empty / failed summarization directory
  }
  if (body.length < 300) {
    quality = 'partial'
    qualityNotes.push('原视频长文总结残缺（长度不足 300 字），以下内容基于摘要与时间轴主题恢复，建议必要时回看原视频或重跑总结。')
  }
  if (transcript.length === 0) {
    quality = 'partial'
    qualityNotes.push('缺少原始字幕/转写记录（transcript.json 为空），结论可信度需人工复核。')
  }

  const platform = id.startsWith('bilibili-') ? 'bilibili' : (id.startsWith('youtube-') ? 'youtube' : 'video')
  const title = (meta.title || id).replace(/\s+/g, ' ').trim()
  const author = (meta.uploader || meta.channel || meta.author || 'Unknown').trim()
  const published = formatDate(meta.upload_date)
  const durationSec = Math.round(Number(meta.duration) || 0)
  const url = canonicalVideoUrl(id, meta)
  const tags = Array.isArray(meta.tags) ? meta.tags.slice(0, 10) : []

  // Convert standalone [MM:SS] markers inside body into clickable video timestamp links
  const linkedBody = body.replace(/\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]/g, (match, a, b, c) => {
    const sec = c !== undefined ? (Number(a) * 3600 + Number(b) * 60 + Number(c)) : (Number(a) * 60 + Number(b))
    const tsHref = timestampUrl(url, sec)
    return tsHref ? `[${match.slice(1, -1)}](${tsHref})` : match
  })

  return {
    id,
    platform,
    title,
    author,
    published,
    durationSec,
    durationStr: formatDuration(durationSec),
    url,
    tags,
    tldr,
    keyTopics,
    body: linkedBody,
    rawBodyLen: body.length,
    transcriptCount: transcript.length,
    quality,
    qualityNotes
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
    `tags: [${src.tags.map(yamlStr).join(', ')}]`,
    '---',
    '',
    `# ${src.title}`,
    '',
    `- **来源**：[${src.platform === 'bilibili' ? 'B站原视频' : 'YouTube 原视频'}](${src.url}) | **UP主/作者**：${src.author} | **发布日期**：${src.published} | **时长**：${src.durationStr}`,
    topics.length ? `- **归属 Wiki 词条**：${topics.map(t => `[[${t}]]`).join(' · ')}` : '- **归属 Wiki 词条**：待归类',
    ''
  ]

  if (src.qualityNotes.length > 0) {
    lines.push(`> ⚠️ **数据质量提示**：${src.qualityNotes.join(' ')}`)
    lines.push('')
  }

  if (src.tldr) {
    lines.push(`> **TL;DR**：${src.tldr}`)
    lines.push('')
  }

  if (src.keyTopics.length > 0) {
    lines.push('## 时间轴导航')
    lines.push('')
    for (const kt of src.keyTopics) {
      const ts = formatDuration(kt.timestamp || 0)
      const href = timestampUrl(src.url, kt.timestamp || 0)
      const desc = kt.description ? ` — ${kt.description}` : ''
      lines.push(`- [${ts}](${href}) **${kt.title || '片段'}**${desc}`)
    }
    lines.push('')
  }

  if (src.body) {
    lines.push('## 精炼正文')
    lines.push('')
    lines.push(src.body)
    lines.push('')
  }

  return lines.join('\n')
}

// ── Step 2: Topic Routing (LLM Auto-Clustering into Coherent Wiki Topics) ───
async function routeSourcesToTopics (cfg, sources) {
  const catalog = sources.map(s => ({
    id: s.id,
    title: s.title,
    author: s.author,
    published: s.published,
    tldr: (s.tldr || s.body.slice(0, 220)).replace(/\s+/g, ' ').slice(0, 240)
  }))

  const system = [
    '你是一个个人知识库（Markdown Wiki）信息架构师。',
    '任务：把一批视频笔记归类到 4–6 个清晰、高内聚的 Wiki 主题词条中。',
    '规则：',
    '1. 主题词条名要简洁、自然、像维基百科/个人技术手账的页面名（不含斜杠或特殊文件系统字符，可用中文+英文专有名词，例如 "Harness-Engineering"、"AI-Coding-工作流与规范"）。',
    '2. 每条视频必须归入 1 个主主题（极少数跨主题的核心视频最多可归入 2 个主题）。',
    '3. 不要制造只有 1 条视频的碎片主题，除非完全无法归类；优先按真实知识脉络聚类。',
    '4. 严格输出 JSON：{"topics": [{"slug": "...", "title": "...", "description": "一句话说明该词条涵盖什么", "sourceIds": ["..."]}]}。'
  ].join('\n')

  const user = `请将以下 ${catalog.length} 个视频归类为 Wiki 主题词条：\n\n${JSON.stringify(catalog, null, 2)}`
  const res = await callLlm(cfg, { system, user, temperature: 0.1, maxTokens: 4096, jsonMode: true })
  let parsed
  try {
    parsed = JSON.parse(res.content)
  } catch {
    const m = res.content.match(/\{[\s\S]*\}/)
    if (!m) throw new Error(`Topic router returned non-JSON: ${res.content.slice(0, 300)}`)
    parsed = JSON.parse(m[0])
  }
  const validIds = new Set(sources.map(s => s.id))
  const topics = (parsed.topics || []).map(t => ({
    slug: String(t.slug || t.title || 'Topic').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, ''),
    title: String(t.title || t.slug || '未命名主题').trim(),
    description: String(t.description || '').trim(),
    sourceIds: [...new Set((t.sourceIds || []).filter(id => validIds.has(id)))]
  })).filter(t => t.sourceIds.length > 0)

  // Ensure no source is dropped
  const assigned = new Set(topics.flatMap(t => t.sourceIds))
  const missing = sources.filter(s => !assigned.has(s.id))
  if (missing.length > 0) {
    topics.push({
      slug: '其他待整理',
      title: '其他待整理',
      description: '暂未归入主主题的零散收藏',
      sourceIds: missing.map(s => s.id)
    })
  }
  return { topics, usage: res.usage }
}

// ── Step 3: Grounded Wiki Topic Compilation (v2: Narrative Wiki + Subtle Footnotes) ──
function buildSourceDigestForCompiler (src, refNum, maxBodyChars) {
  const parts = [
    `=== 参考来源 [${refNum}] ===`,
    `标题: ${src.title}`,
    `发布日期: ${src.published} | 时长: ${src.durationStr} | 数据质量: ${src.quality}`,
    src.tldr ? `核心摘要: ${src.tldr}` : ''
  ]
  if (src.keyTopics.length > 0) {
    parts.push('时间轴要点:')
    for (const kt of src.keyTopics.slice(0, 18)) {
      parts.push(`- [${formatDuration(kt.timestamp || 0)}] ${kt.title}: ${kt.description || ''}`)
    }
  }
  if (src.body) {
    const clipped = src.body.length > maxBodyChars
      ? src.body.slice(0, maxBodyChars) + '\n...(后文已截断)...'
      : src.body
    parts.push('详细素材:')
    parts.push(clipped)
  }
  return parts.filter(Boolean).join('\n')
}

async function compileWikiTopic (cfg, topic, topicSources, allTopicSlugs) {
  const perSourceBudget = topicSources.length >= 6 ? 4000 : (topicSources.length >= 4 ? 5400 : 7500)
  const sourceBundle = topicSources.map((s, idx) => buildSourceDigestForCompiler(s, idx + 1, perSourceBudget)).join('\n\n')
  const otherTopics = allTopicSlugs.filter(s => s !== topic.slug)
  const refList = topicSources.map((s, idx) => `[${idx + 1}] ${s.title}`).join('\n')

  const system = [
    '你是一位顶尖技术专栏作家兼个人知识库主编，正在把多篇关于同一主题的视频笔记，重写成一篇真正让人“愿意一口气读完、三个月后随时翻阅”的高可读 Wiki 词条。',
    '',
    '【最高优先级：阅读流畅度与整体感（绝不把文章撕碎）】：',
    '1. 写成一篇完整、连贯、逻辑递进的技术长文/手册，而不是“多篇视频要点的拼贴清单”。',
    '2. 深度融合，禁止按来源/作者分块罗列：绝不要出现“A版六层架构 / B版六大模块 / C版四大要点”这种读书报告式堆砌！把多个来源里重复或相似的观点，融合成一套清晰统一的叙事框架讲透。',
    '3. 正文中严禁出现任何 BV 号、source ID（如 bilibili-BV...）或解说/搬运 UP 主的网名（如 code秘密花园、唐国梁、八百米远射等）。只有当行业一手公司或核心人物本身是内容主体时才点名（例如 Anthropic、OpenAI、DeepMind、Dex Horthy、Mitchell Hashimoto、Andrej Karpathy、Theo 等）。',
    '4. 极度克制的维基百科式角标：',
    '   - 开篇导语（3–4 句）**不加任何角标**，保持干净利落的第一印象；',
    '   - 正文仅在**段落末尾**或**关键具体数据/实战案例句末**轻标一个数字角标，格式为 `[^1]`（多个来源并列写成 `[^1][^2]`）；',
    '   - 同一段落连续几句来自同一来源，只在段尾标一次，绝不要每句话后面都贴标签！整篇文章控制角标自然稀疏，读起来几乎感觉不到它的存在。',
    '5. 严守事实边界：所有数据、案例、命令参数、工具特性、正反观点必须严格来自所给素材，严禁编造；若某来源标注 `数据质量: partial`，不要脑补缺失细节。',
    '6. 诚实保留争议、边界与避坑警告：把泼冷水、失效前提、实测翻车和副作用写清楚，这是高价值知识的核心。',
    '7. 不要输出 YAML frontmatter，不要输出 `## 参考来源`（程序会自动在文末附加规范的来源映射表）。',
    '',
    '【推荐篇章节奏（可根据主题自然微调标题，不要机械套模板）】：',
    '- 开篇导语：一段 3–5 句的精炼导读（纯文字，无角标），直接讲清这个主题的核心命题与当下共识；',
    '- 2–4 个有逻辑推进的主体章节（例如：为什么会出现 / 核心原理与统一框架 / 工程实践与关键参数 / 方案横向对比表，用流畅段落为主，只在真正需要横向对比时用简洁表格，表格里也不堆砌长标签）；',
    '- `## 争议、边界与避坑`（集中讲透分歧、局限与常见误区）；',
    '- `## 延伸阅读`（仅从给定其他词条中挑选真正相关的 1–3 个，写成 `[[词条slug]]` + 半句自然过渡，不要硬凑）。'
  ].join('\n')

  const user = [
    `词条标题：${topic.title}`,
    `词条定位：${topic.description}`,
    `可关联的其他 Wiki 词条 slug：${otherTopics.join(', ') || '无'}`,
    '',
    '可用角标编号对照（正文中只用 [^1] ~ [^' + topicSources.length + ']）：',
    refList,
    '',
    '以下是原始素材：',
    '',
    sourceBundle
  ].join('\n')

  const res = await callLlm(cfg, { system, user, temperature: 0.25, maxTokens: 24576 })
  if (!res.content || res.content.length < 300 || res.finishReason === 'length') {
    throw new Error(`Wiki compilation for ${topic.slug} incomplete (len=${res.content.length}, finish_reason=${res.finishReason})`)
  }
  return res
}

function renderWikiPage (topic, bodyMarkdown, topicSources) {
  const today = new Date().toISOString().slice(0, 10)
  // Strip accidental H1 duplicate or trailing "## 参考来源" if emitted by model
  const cleanBody = bodyMarkdown.trim()
    .replace(/^#\s+[^\n]+\n+/, '')
    .replace(/\n##\s*(?:参考来源|来源清单|参考资料)[\s\S]*$/i, '')
    .replace(/`(\[\^\d+\](?:\s*\[\^\d+\])*)`/g, '$1')
    .replace(/`(\[\[[^\]]+\]\])`/g, '$1')
    .trim()

  const refLines = [
    '## 参考来源',
    '',
    ...topicSources.map((s, idx) =>
      `[^${idx + 1}]: [[${s.id}|${s.title.replace(/\|/g, '｜')}]]（${s.author} · ${s.published} · ${s.durationStr}${s.quality !== 'complete' ? ' · ⚠️原总结残缺' : ''}）`
    )
  ]

  const header = [
    '---',
    `slug: ${yamlStr(topic.slug)}`,
    `title: ${yamlStr(topic.title)}`,
    `description: ${yamlStr(topic.description)}`,
    `updated: ${yamlStr(today)}`,
    `source_count: ${topicSources.length}`,
    `sources: [${topicSources.map(s => yamlStr(s.id)).join(', ')}]`,
    '---',
    '',
    `# ${topic.title}`,
    '',
    cleanBody,
    '',
    '---',
    '',
    ...refLines,
    ''
  ]
  return header.join('\n')
}

// ── Step 4: Citation & Readability Verifier ─────────────────────────────────
function verifyWikiPage (topic, markdown, validSourceIds, validTopicSlugs) {
  const withoutFm = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
  const [bodyPart] = withoutFm.split(/\n##\s*参考来源\b/)
  const fnMatches = [...bodyPart.matchAll(/\[\^(\d+)\]/g)].map(m => Number(m[1]))
  const citedIndices = new Set(fnMatches)
  const invalidFootnotes = [...citedIndices].filter(n => n < 1 || n > topic.sourceIds.length)
  const rawBvInBody = (bodyPart.match(/\b(?:bilibili-)?BV[0-9A-Za-z]{8,}\b/g) || []).length

  const wikilinks = [...markdown.matchAll(/\[\[([^\]|#\\]+)(?:\\?\|[^\]]+)?\]\]/g)].map(m => m[1].trim())
  const broken = []
  for (const target of wikilinks) {
    if (target === 'index') continue
    if (!validSourceIds.has(target) && !validTopicSlugs.has(target)) broken.push(target)
  }

  const missingSources = topic.sourceIds.filter((_, idx) => !citedIndices.has(idx + 1))
  return {
    slug: topic.slug,
    footnoteCount: fnMatches.length,
    citedSourceCount: citedIndices.size - invalidFootnotes.length,
    expectedSourceCount: topic.sourceIds.length,
    missingSources,
    brokenLinks: [...new Set([...broken, ...invalidFootnotes.map(n => `[^${n}]`)])],
    rawBvInBody
  }
}

// ── Step 5: Index Generation ────────────────────────────────────────────────
function renderIndexMarkdown (topics, sourcesById, verificationMap) {
  const today = new Date().toISOString().slice(0, 10)
  const totalSources = sourcesById.size
  const partialCount = [...sourcesById.values()].filter(s => s.quality !== 'complete').length

  const lines = [
    '---',
    'title: "Personal Knowledge Wiki"',
    `updated: ${yamlStr(today)}`,
    `topic_count: ${topics.length}`,
    `source_count: ${totalSources}`,
    '---',
    '',
    '# Personal Knowledge Wiki',
    '',
    `> 从 **${totalSources}** 条收藏视频精炼编译出 **${topics.length}** 篇交叉引用的主题词条（其中 ${partialCount} 条源笔记标记为残缺需留意）。所有 \`sources/\` 单篇卡片只增不改；\`wiki/\` 词条每条结论均带 \`[[来源]]\` 双链，并由 Git 记录每次演进。`,
    '',
    '## 主题词条目录（Wiki）',
    '',
    '| 词条 | 简介 | 综合来源 | 引用校验 |',
    '|------|------|----------|----------|'
  ]

  for (const t of topics) {
    const v = verificationMap.get(t.slug)
    const status = v
      ? (v.brokenLinks.length === 0 && v.missingSources.length === 0
          ? `✅ ${v.citedSourceCount}/${v.expectedSourceCount}`
          : `⚠️ 覆盖 ${v.citedSourceCount}/${v.expectedSourceCount}${v.brokenLinks.length ? ` · 断链 ${v.brokenLinks.length}` : ''}`)
      : '—'
    lines.push(`| [[${t.slug}\\|${t.title}]] | ${t.description} | ${t.sourceIds.length} 篇 | ${status} |`)
  }

  lines.push('')
  lines.push('## 全部原始视频卡片（Sources）')
  lines.push('')
  lines.push('| 视频卡片 | 作者 | 日期 | 时长 | 归属词条 | 质量 |')
  lines.push('|----------|------|------|------|----------|------|')

  const sourceTopics = new Map()
  for (const t of topics) {
    for (const sid of t.sourceIds) {
      if (!sourceTopics.has(sid)) sourceTopics.set(sid, [])
      sourceTopics.get(sid).push(t.slug)
    }
  }

  const sortedSources = [...sourcesById.values()].sort((a, b) => (b.published || '').localeCompare(a.published || ''))
  for (const s of sortedSources) {
    const tLinks = (sourceTopics.get(s.id) || []).map(slug => `[[${slug}]]`).join(', ')
    const q = s.quality === 'complete' ? '✅' : '⚠️ partial'
    lines.push(`| [[${s.id}\\|${s.title.replace(/\|/g, '｜')}]] | ${s.author} | ${s.published} | ${s.durationStr} | ${tLinks || '—'} | ${q} |`)
  }

  lines.push('')
  return lines.join('\n')
}

// ── Git Helper ──────────────────────────────────────────────────────────────
function ensureGitCommit (wikiDir, message) {
  const git = (...args) => execFileSync('git', args, { cwd: wikiDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  if (!fs.existsSync(path.join(wikiDir, '.git'))) {
    git('init')
    git('config', 'user.name', 'Wiki Builder')
    git('config', 'user.email', 'wiki@local')
  }
  git('add', '-A')
  const status = git('status', '--porcelain').trim()
  if (!status) return false
  git('commit', '-m', message)
  return true
}

// ── Main ────────────────────────────────────────────────────────────────────
async function main () {
  const args = parseArgs(process.argv.slice(2))
  const sourcesOutDir = path.join(args.wikiDir, 'sources')
  const wikiOutDir = path.join(args.wikiDir, 'wiki')
  fs.mkdirSync(sourcesOutDir, { recursive: true })
  fs.mkdirSync(wikiOutDir, { recursive: true })

  // 1. Scan & load video sources
  const entries = fs.readdirSync(args.sourceDir, { withFileTypes: true })
    .filter(e => e.isDirectory())
    .map(e => e.name)
    .filter(name => !args.only || args.only.includes(name))
    .sort()

  const sources = []
  const skipped = []
  for (const name of entries) {
    const src = loadVideoSource(path.join(args.sourceDir, name))
    if (!src) {
      skipped.push(name)
      continue
    }
    sources.push(src)
  }

  console.log(`[ingest] Loaded ${sources.length} valid videos (skipped ${skipped.length} empty).`)
  if (sources.length === 0) process.exit(1)

  const sourcesById = new Map(sources.map(s => [s.id, s]))

  // 2. Determine topics (either via --topic-map JSON or LLM auto-routing)
  let cfg = null
  let topics = []
  if (args.topicMap && fs.existsSync(args.topicMap)) {
    const raw = JSON.parse(fs.readFileSync(args.topicMap, 'utf8'))
    topics = raw.topics || raw
    console.log(`[route] Loaded ${topics.length} topics from ${args.topicMap}`)
  } else if (!args.skipCompile) {
    cfg = resolveLlmConfig(args.provider, args.model)
    console.log(`[route] Auto-routing ${sources.length} sources via ${cfg.provider} (${cfg.model})...`)
    const routed = await routeSourcesToTopics(cfg, sources)
    topics = routed.topics
    console.log(`[route] Proposed ${topics.length} topics:`)
    for (const t of topics) {
      console.log(`  - ${t.slug} (${t.sourceIds.length}): ${t.title}`)
    }
  }

  // Write immutable source cards (mapping each source to its routed topics)
  const sourceTopicMap = new Map()
  for (const t of topics) {
    for (const sid of t.sourceIds) {
      if (!sourceTopicMap.has(sid)) sourceTopicMap.set(sid, [])
      sourceTopicMap.get(sid).push(t.slug)
    }
  }

  let writtenSources = 0
  for (const src of sources) {
    const outPath = path.join(sourcesOutDir, `${src.id}.md`)
    if (!fs.existsSync(outPath) || args.forceSources) {
      fs.writeFileSync(outPath, renderSourceMarkdown(src, sourceTopicMap.get(src.id) || []), 'utf8')
      writtenSources++
    }
  }
  console.log(`[sources] Wrote ${writtenSources} source cards to ${sourcesOutDir}`)

  // Save manifest for reproducibility
  const manifestPath = path.join(args.wikiDir, 'wiki-manifest.json')
  fs.writeFileSync(manifestPath, JSON.stringify({ generatedAt: new Date().toISOString(), topics }, null, 2), 'utf8')

  // 3. Compile Wiki topic pages in parallel (bounded concurrency = 3)
  const verificationMap = new Map()
  if (!args.skipCompile) {
    if (!cfg) cfg = resolveLlmConfig(args.provider, args.model)
    const validSourceIds = new Set(sources.map(s => s.id))
    const allTopicSlugs = topics.map(t => t.slug)
    const validTopicSlugs = new Set(allTopicSlugs)

    console.log(`[compile] Compiling ${topics.length} wiki pages via ${cfg.provider} (${cfg.model})...`)
    const queue = [...topics]
    const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length > 0) {
        const topic = queue.shift()
        const tSources = topic.sourceIds.map(id => sourcesById.get(id)).filter(Boolean)
        const t0 = Date.now()
        const res = await compileWikiTopic(cfg, topic, tSources, allTopicSlugs)
        const pageMd = renderWikiPage(topic, res.content, tSources)
        const outPath = path.join(wikiOutDir, `${topic.slug}.md`)
        fs.writeFileSync(outPath, pageMd, 'utf8')
        const check = verifyWikiPage(topic, pageMd, validSourceIds, validTopicSlugs)
        verificationMap.set(topic.slug, check)
        const sec = ((Date.now() - t0) / 1000).toFixed(1)
        console.log(`  ✔ wiki/${topic.slug}.md (${pageMd.length} chars, ${sec}s) | cited ${check.citedSourceCount}/${check.expectedSourceCount} | fn=${check.footnoteCount} | rawBv=${check.rawBvInBody} | broken=${check.brokenLinks.length}`)
        if (check.brokenLinks.length > 0) {
          console.log(`    ⚠ broken links: ${check.brokenLinks.join(', ')}`)
        }
        if (check.missingSources.length > 0) {
          console.log(`    ⚠ uncited sources: ${check.missingSources.join(', ')}`)
        }
      }
    })
    await Promise.all(workers)
  }

  // 4. Write index.md
  const indexMd = renderIndexMarkdown(topics, sourcesById, verificationMap)
  fs.writeFileSync(path.join(args.wikiDir, 'index.md'), indexMd, 'utf8')
  console.log(`[index] Wrote ${path.join(args.wikiDir, 'index.md')}`)

  // 5. Auto git commit
  if (!args.skipGit) {
    const committed = ensureGitCommit(args.wikiDir, `wiki: compile ${topics.length} topics from ${sources.length} video sources`)
    console.log(committed ? '[git] Committed new wiki snapshot.' : '[git] No changes to commit.')
  }
}

main().catch(err => {
  console.error('[error]', err)
  process.exit(1)
})
