#!/usr/bin/env node
// Bilibili Feed Denoiser — 极简本地服务（零依赖，Node >= 22）
// 提供：
//   GET  /bili-denoiser.js   → Bilibili-Evolved 自定义组件直链（功能库 → 链接添加）
//   GET  /health             → 运行状态与今日统计
//   POST /api/filter-cards   → 批量 AI 降噪判卡（带本地持久化缓存）
//   POST /api/feedback       → 记录“误判保留”等人工反馈，立即覆写缓存

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const DATA_DIR = path.join(__dirname, 'data')
const CACHE_FILE = path.join(DATA_DIR, 'verdict-cache.json')
const LOG_FILE = path.join(DATA_DIR, 'usage-log.jsonl')
const COMPONENT_FILE = path.join(__dirname, 'component', 'bili-denoiser.js')

const HOST = process.env.DENOISER_HOST || '127.0.0.1'
const PORT = Number(process.env.DENOISER_PORT || 3789)
const MAX_CACHE_ENTRIES = 5000
const BATCH_SIZE = 20

fs.mkdirSync(DATA_DIR, { recursive: true })

// ── 读取可用 LLM 凭据（自动探测，零硬编码密钥）──────────────────────────────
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

export function resolveLlmConfig () {
  if (process.env.LLM_API_KEY) {
    return {
      provider: 'custom',
      baseUrl: (process.env.LLM_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, ''),
      apiKey: process.env.LLM_API_KEY,
      model: process.env.LLM_MODEL || 'google/gemini-2.5-flash-lite'
    }
  }
  const opencodeKey = process.env.OPENCODE_GO_API_KEY || readFileTrim(path.join(ROOT_DIR, '.secrets', 'opencode-go.key')) || readDshOpencodeKey()
  if (opencodeKey && process.env.LLM_PROVIDER !== 'openrouter') {
    return {
      provider: 'opencode-go',
      baseUrl: (process.env.LLM_BASE_URL || 'https://opencode.ai/inference/go/openai/v1').replace(/\/$/, ''),
      apiKey: opencodeKey,
      model: process.env.LLM_MODEL || 'deepseek-v4.1-flash'
    }
  }
  const openrouterKey = process.env.OPENROUTER_API_KEY || readFileTrim(path.join(ROOT_DIR, '.secrets', 'openrouter.key'))
  if (openrouterKey) {
    return {
      provider: 'openrouter',
      baseUrl: (process.env.LLM_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, ''),
      apiKey: openrouterKey,
      model: process.env.LLM_MODEL || 'google/gemini-2.5-flash-lite'
    }
  }
  return { provider: 'none', baseUrl: '', apiKey: '', model: '' }
}

// ── LLM 批处理筛卡 ──────────────────────────────────────────────────────────
const DEFAULT_RULES = [
  '绝大多数正常视频（正常科普、游戏、科技评测、生活、影评、商业分析、正常提问式标题）一律判 keep！宁可漏掉不要误杀。',
  '只有明显命中以下噪声才判 dim 或 hide：1) 营销诈骗/割韭菜/荐股带单（hide）；2) 极端震惊体/纯情绪宣泄/阵营引战（dim/hide）；3) 旧闻包装成突发/最新（dim）；4) 明显 AI 洗稿搬运水视频（dim）。'
].join('\n')

function buildPrompt (cards, rules) {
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
      '请逐条判断输入视频卡片是否值得用户花时间点开，严格输出 JSON 对象：',
      '{"verdicts":[{"bvid":"BV...","action":"keep|dim|hide","tag":"2-5字标签","reason":"<=16字极简理由"}]}',
      '',
      '判断规则：',
      rules || DEFAULT_RULES,
      '',
      'action 含义：',
      '- keep：正常展示；若是明显高质量内容，tag 填"干货"或"深度"，普通保留 tag 填""。',
      '- dim：疑似标题党/水视频/情绪输出/旧闻翻炒，半透明降噪。',
      '- hide：明显诈骗/割韭菜/极端震惊体垃圾，强折叠。',
      '只输出合法 JSON，不要 markdown 代码块或额外解释。'
    ].join('\n'),
    user: JSON.stringify({ cards: items })
  }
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

export async function judgeBatchWithLlm (cards, rules, llm = resolveLlmConfig()) {
  if (!llm.apiKey) {
    throw new Error('未检测到可用 LLM API Key（请设置 LLM_API_KEY / OPENROUTER_API_KEY 或检查 .secrets/）')
  }
  const { system, user } = buildPrompt(cards, rules)
  const res = await fetch(`${llm.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${llm.apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: llm.model,
      temperature: 0,
      max_tokens: 1800,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ]
    }),
    signal: AbortSignal.timeout(30000)
  })
  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`LLM HTTP ${res.status}: ${errText.slice(0, 200)}`)
  }
  const data = await res.json()
  const content = data?.choices?.[0]?.message?.content || ''
  const parsed = extractJsonObject(content)
  const list = Array.isArray(parsed?.verdicts) ? parsed.verdicts : []
  const byBvid = new Map()
  for (const v of list) {
    if (!v || !v.bvid) continue
    const action = ['keep', 'dim', 'hide'].includes(v.action) ? v.action : 'keep'
    byBvid.set(String(v.bvid), {
      bvid: String(v.bvid),
      action,
      tag: String(v.tag || '').slice(0, 12),
      reason: String(v.reason || '').slice(0, 32)
    })
  }
  return {
    verdicts: cards.map(c => byBvid.get(c.bvid) || { bvid: c.bvid, action: 'keep', tag: '', reason: '' }),
    usage: data?.usage || null
  }
}

// ── HTTP Server ─────────────────────────────────────────────────────────────
function setCors (res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
}

function sendJson (res, status, obj) {
  setCors(res)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(obj))
}

function readBody (req) {
  return new Promise((resolve, reject) => {
    let raw = ''
    req.on('data', chunk => {
      raw += chunk
      if (raw.length > 2 * 1024 * 1024) {
        req.destroy()
        reject(new Error('Body too large'))
      }
    })
    req.on('end', () => resolve(raw))
    req.on('error', reject)
  })
}

export function createServer ({ judgeFn = judgeBatchWithLlm, cacheFile = CACHE_FILE, logFile = LOG_FILE } = {}) {
  const localCache = (() => {
    try {
      if (!fs.existsSync(cacheFile)) return {}
      return JSON.parse(fs.readFileSync(cacheFile, 'utf8')) || {}
    } catch {
      return {}
    }
  })()

  const persistCache = () => {
    const keys = Object.keys(localCache)
    if (keys.length > MAX_CACHE_ENTRIES) {
      keys
        .sort((a, b) => (localCache[a].ts || 0) - (localCache[b].ts || 0))
        .slice(0, keys.length - MAX_CACHE_ENTRIES)
        .forEach(k => delete localCache[k])
    }
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true })
    fs.writeFileSync(cacheFile, JSON.stringify(localCache, null, 2))
  }

  const writeLog = entry => {
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true })
      fs.appendFileSync(logFile, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n')
    } catch {}
  }

  return http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      setCors(res)
      res.writeHead(204)
      res.end()
      return
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`)

    if (req.method === 'GET' && url.pathname === '/health') {
      const llm = resolveLlmConfig()
      return sendJson(res, 200, {
        ok: true,
        provider: llm.provider,
        model: llm.model,
        cachedCards: Object.keys(localCache).length
      })
    }

    if (req.method === 'GET' && url.pathname === '/bili-denoiser.js') {
      try {
        const code = fs.readFileSync(COMPONENT_FILE, 'utf8')
        setCors(res)
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store'
        })
        res.end(code)
      } catch (err) {
        sendJson(res, 500, { error: String(err.message || err) })
      }
      return
    }

    if (req.method === 'POST' && url.pathname === '/api/filter-cards') {
      try {
        const body = JSON.parse((await readBody(req)) || '{}')
        const cards = Array.isArray(body.cards) ? body.cards.filter(c => c && c.bvid && c.title) : []
        const rules = typeof body.rules === 'string' ? body.rules.trim() : ''
        const forceRefresh = Boolean(body.forceRefresh)

        if (cards.length === 0) {
          return sendJson(res, 200, { verdicts: {}, fromCache: 0, fromLlm: 0 })
        }

        const results = {}
        const uncached = []
        let fromCache = 0

        for (const card of cards) {
          const hit = !forceRefresh && localCache[card.bvid]
          if (hit) {
            results[card.bvid] = hit
            fromCache++
          } else {
            uncached.push(card)
          }
        }

        let fromLlm = 0
        for (let i = 0; i < uncached.length; i += BATCH_SIZE) {
          const chunk = uncached.slice(i, i + BATCH_SIZE)
          const { verdicts, usage } = await judgeFn(chunk, rules)
          const now = Date.now()
          for (const v of verdicts) {
            const record = { ...v, source: 'llm', ts: now }
            localCache[v.bvid] = record
            results[v.bvid] = record
            fromLlm++
          }
          writeLog({
            event: 'filter-batch',
            count: chunk.length,
            filtered: verdicts.filter(v => v.action !== 'keep').length,
            usage
          })
        }

        if (fromLlm > 0) persistCache()
        return sendJson(res, 200, { verdicts: results, fromCache, fromLlm })
      } catch (err) {
        writeLog({ event: 'filter-error', error: String(err.message || err) })
        return sendJson(res, 502, { error: String(err.message || err) })
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/feedback') {
      try {
        const body = JSON.parse((await readBody(req)) || '{}')
        const bvid = String(body.bvid || '').trim()
        const action = ['keep', 'dim', 'hide'].includes(body.action) ? body.action : 'keep'
        if (!bvid) return sendJson(res, 400, { error: 'missing bvid' })

        const prev = localCache[bvid] || null
        localCache[bvid] = {
          bvid,
          action,
          tag: action === 'keep' ? '人工保留' : (body.tag || '人工屏蔽'),
          reason: String(body.reason || (action === 'keep' ? '用户标记误判' : '用户手动屏蔽')).slice(0, 32),
          source: 'user',
          ts: Date.now()
        }
        persistCache()
        writeLog({
          event: 'user-feedback',
          bvid,
          title: String(body.title || '').slice(0, 120),
          author: String(body.author || '').slice(0, 40),
          prevAction: prev?.action || null,
          prevTag: prev?.tag || null,
          newAction: action
        })
        return sendJson(res, 200, { ok: true, verdict: localCache[bvid] })
      } catch (err) {
        return sendJson(res, 400, { error: String(err.message || err) })
      }
    }

    sendJson(res, 404, { error: 'Not found' })
  })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createServer()
  const llm = resolveLlmConfig()
  server.listen(PORT, HOST, () => {
    console.log(`[bili-denoiser] 服务已启动: http://${HOST}:${PORT}`)
    console.log(`[bili-denoiser] Bilibili-Evolved 链接添加地址: http://${HOST}:${PORT}/bili-denoiser.js`)
    console.log(`[bili-denoiser] LLM 通道: ${llm.provider} (${llm.model || '未配置'})`)
  })
}
