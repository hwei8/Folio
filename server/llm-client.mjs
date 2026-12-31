// Unified LLM Client for Folio & Wiki Builder
// Priority order (cost-optimized for user's OpenCode Go subscription):
//   1. OpenCode CLI (`opencode-go/deepseek-v4.1-flash` default; supports text + multiple WebP image attachments via `-f`, $0 subscription cost!)
//   2. OpenCode CLI secondary (`opencode-go/gemini-4-argon` if primary fails or hits context/modality limits)
//   3. OpenRouter API fallback (`.secrets/openrouter.key`, pay-as-you-go — also used for raw audio transcription `input_audio`)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

function readFileTrim (p) {
  try { return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : '' } catch { return '' }
}

export async function resolveOpenCodeBin () {
  if (process.env.OPENCODE_BIN && fs.existsSync(process.env.OPENCODE_BIN)) return process.env.OPENCODE_BIN
  const candidates = [
    path.join(os.homedir(), '.opencode', 'bin', 'opencode'),
    '/usr/local/bin/opencode',
    '/usr/bin/opencode'
  ]
  for (const c of candidates) {
    if (fs.existsSync(c)) return c
  }
  try {
    const { stdout } = await execFileAsync('which', ['opencode'])
    const found = stdout.trim()
    if (found) return found
  } catch {}
  return null
}

export function resolveOpenRouterConfig (defaultModel = 'google/gemini-3.8-flash') {
  if (process.env.LLM_API_KEY) {
    return {
      provider: 'custom',
      baseUrl: (process.env.LLM_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, ''),
      apiKey: process.env.LLM_API_KEY,
      model: process.env.LLM_MODEL || defaultModel
    }
  }
  const openrouterKey = process.env.OPENROUTER_API_KEY || readFileTrim(path.join(ROOT_DIR, '.secrets', 'openrouter.key'))
  if (!openrouterKey) return null
  return {
    provider: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKey: openrouterKey,
    model: process.env.OPENROUTER_MODEL || defaultModel
  }
}

export function parseJsonResponse (raw) {
  const s = String(raw || '').trim()
  try { return JSON.parse(s) } catch {}
  // Strip ```json ... ``` code fences if present
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced) {
    try { return JSON.parse(fenced[1].trim()) } catch {}
  }
  const first = s.indexOf('{')
  const last = s.lastIndexOf('}')
  if (first !== -1 && last > first) {
    return JSON.parse(s.slice(first, last + 1))
  }
  throw new Error(`LLM returned non-JSON: ${s.slice(0, 260)}`)
}

// Run OpenCode CLI cleanly via stdin + optional image file attachments (-f)
export async function callOpenCodeCli ({
  model = process.env.OPENCODE_MODEL || 'opencode-go/deepseek-v4.1-flash',
  system = '',
  prompt = '',
  files = [],
  timeoutMs = 240000
}) {
  const bin = await resolveOpenCodeBin()
  if (!bin) throw new Error('opencode CLI binary not found')

  const validFiles = (files || []).filter(f => f && fs.existsSync(f))
  const args = ['run', '--archived', '--model', model, '--format', 'json']
  for (const f of validFiles) {
    args.push('-f', f)
  }

  const combinedPrompt = [
    'IMPORTANT EXECUTION CONSTRAINT: You are being invoked as a pure text/multimodal synthesis API. Do NOT call any tools, do NOT inspect workspace files, do NOT run shell commands. Respond ONLY with the requested output directly.',
    '',
    system ? `<system_instructions>\n${system}\n</system_instructions>\n` : '',
    prompt
  ].filter(Boolean).join('\n')

  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: os.tmpdir(),
      env: { ...process.env }
    })

    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill('SIGTERM') } catch {}
      reject(new Error(`opencode CLI timeout after ${Math.round(timeoutMs / 1000)}s (${model})`))
    }, timeoutMs)

    child.stdout.on('data', chunk => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8') })

    child.on('error', err => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })

    child.on('close', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)

      const textParts = []
      let finishReason = ''
      let errMsg = ''
      let tokens = null

      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('{')) continue
        try {
          const ev = JSON.parse(trimmed)
          if (ev.type === 'text' && ev.part?.text) {
            textParts.push(ev.part.text)
          } else if (ev.type === 'step_finish') {
            finishReason = ev.part?.reason || finishReason
            tokens = ev.part?.tokens || tokens
          } else if (ev.type === 'error' || ev.error) {
            errMsg = typeof ev.error === 'string' ? ev.error : JSON.stringify(ev.error || ev)
          }
        } catch {}
      }

      const content = textParts.join('').trim()
      if (!content) {
        return reject(new Error(`opencode CLI (${model}) returned empty output (code=${code}): ${errMsg || stderr.slice(0, 300) || stdout.slice(0, 300)}`))
      }
      if (finishReason === 'length') {
        return reject(new Error(`opencode CLI (${model}) output truncated (finish_reason=length, len=${content.length})`))
      }
      resolve({ content, provider: 'opencode-go', model, usage: tokens })
    })

    child.stdin.write(combinedPrompt)
    child.stdin.end()
  })
}

async function callOpenRouterHttp (cfg, { system, userContent, temperature = 0.2, maxTokens = 24576, jsonMode = false, timeoutMs = 240000 }) {
  const body = {
    model: cfg.model,
    temperature,
    max_tokens: maxTokens,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: userContent }
    ]
  }
  if (jsonMode) body.response_format = { type: 'json_object' }

  const resp = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
      'HTTP-Referer': 'https://local.folio-wiki',
      'X-Title': 'Folio Personal Knowledge Workbench'
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  })
  const text = await resp.text()
  if (!resp.ok) throw new Error(`OpenRouter HTTP ${resp.status}: ${text.slice(0, 320)}`)
  const data = JSON.parse(text)
  const choice = data?.choices?.[0]
  const content = (choice?.message?.content || '').trim()
  if (!content || choice?.finish_reason === 'length') {
    throw new Error(`OpenRouter output incomplete (finish_reason=${choice?.finish_reason}, len=${content.length})`)
  }
  return { content, provider: cfg.provider, model: cfg.model, usage: data?.usage || null }
}

/**
 * Direct single-model connectivity test (BYPASSES fallback chain so primary failures are never masked!).
 */
export async function pingProviderModel ({ provider = 'opencode-go', model = '', timeoutMs = 45000 } = {}) {
  const t0 = Date.now()
  if (provider === 'opencode-go') {
    const bin = await resolveOpenCodeBin()
    if (!bin) return { ok: false, provider, model, latencyMs: Date.now() - t0, error: '未找到 opencode 可执行文件' }
    try {
      const res = await callOpenCodeCli({
        model: model || 'opencode-go/deepseek-v4.1-flash',
        system: 'Reply with strictly valid JSON: {"ok":true}',
        prompt: 'ping',
        timeoutMs
      })
      return { ok: true, provider, model: res.model, latencyMs: Date.now() - t0 }
    } catch (err) {
      return { ok: false, provider, model, latencyMs: Date.now() - t0, error: String(err.message || err).slice(0, 180) }
    }
  }

  const orCfg = resolveOpenRouterConfig(model || 'google/gemini-3.8-flash')
  if (!orCfg) return { ok: false, provider: 'openrouter', model, latencyMs: Date.now() - t0, error: '未配置 OpenRouter API Key' }
  const cfg = { ...orCfg, model: model || orCfg.model }
  try {
    await callOpenRouterHttp(cfg, {
      system: 'Reply with strictly valid JSON: {"ok":true}',
      userContent: 'ping',
      temperature: 0,
      maxTokens: 64,
      jsonMode: true,
      timeoutMs
    })
    return { ok: true, provider: cfg.provider, model: cfg.model, latencyMs: Date.now() - t0 }
  } catch (err) {
    return { ok: false, provider: cfg.provider, model: cfg.model, latencyMs: Date.now() - t0, error: String(err.message || err).slice(0, 180) }
  }
}

/**
 * Unified text + optional image completion with explicit paid-fallback control.
 * - `images`: array of `{ label, filePath }` (attached natively via `-f` on OpenCode, or data-URL on OpenRouter)
 */
export async function completeUnified ({
  system = '',
  prompt = '',
  images = [],
  jsonMode = false,
  temperature = 0.2,
  maxTokens = 24576,
  preferredProvider = process.env.LLM_PROVIDER || 'opencode-go',
  opencodeModel = process.env.OPENCODE_MODEL || 'opencode-go/deepseek-v4.1-flash',
  opencodeFallbackModel = 'opencode-go/gemini-4-argon',
  openrouterModel = 'google/gemini-3.8-flash',
  allowPaidFallback = true,
  timeoutMs = 240000
}) {
  const errors = []
  const validImages = (images || []).filter(img => img?.filePath && fs.existsSync(img.filePath))

  // Build filename mapping hint for OpenCode `-f` attachments
  const imageHint = validImages.length > 0
    ? '\n\n以下是通过附件传入的关键帧图片（按文件名对应帧 ID）：\n' +
      validImages.map(img => `- 附件文件 \`${path.basename(img.filePath)}\` = ${img.label}`).join('\n')
    : ''

  // 1. Primary: OpenCode Go subscription (unless explicitly forced to openrouter/custom)
  if (preferredProvider !== 'openrouter' && preferredProvider !== 'custom' && !process.env.LLM_API_KEY) {
    const modelsToTry = [opencodeModel]
    if (opencodeFallbackModel && opencodeFallbackModel !== opencodeModel) {
      modelsToTry.push(opencodeFallbackModel)
    }

    for (const mdl of modelsToTry) {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const res = await callOpenCodeCli({
            model: mdl,
            system,
            prompt: prompt + imageHint,
            files: validImages.map(img => img.filePath),
            timeoutMs
          })
          if (jsonMode) {
            const parsed = parseJsonResponse(res.content)
            return { ...res, parsed }
          }
          return res
        } catch (err) {
          errors.push(`opencode(${mdl}#${attempt}): ${String(err.message || err).slice(0, 140)}`)
          if (attempt === 1 && /non-JSON|truncated/i.test(String(err.message || ''))) continue
          break
        }
      }
    }

    if (!allowPaidFallback) {
      throw new Error(`主模型（OpenCode Go）调用失败且已关闭付费后备（OpenRouter）：${errors.join(' ; ')}`)
    }
  }

  // 2. OpenRouter / Custom HTTP provider
  const orCfg = resolveOpenRouterConfig(openrouterModel)
  if (!orCfg) {
    throw new Error(`All LLM providers failed: ${errors.join(' ; ')}`)
  }
  const effectiveOrCfg = { ...orCfg, model: openrouterModel || orCfg.model }

  let userContent
  if (validImages.length > 0) {
    userContent = [{ type: 'text', text: prompt + '\n\n以下是带时间戳的候选关键帧：' }]
    for (const img of validImages) {
      const b64 = fs.readFileSync(img.filePath).toString('base64')
      userContent.push({ type: 'text', text: img.label })
      userContent.push({ type: 'image_url', image_url: { url: `data:image/webp;base64,${b64}` } })
    }
  } else {
    userContent = prompt
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await callOpenRouterHttp(effectiveOrCfg, { system, userContent, temperature, maxTokens, jsonMode, timeoutMs })
      if (jsonMode) {
        const parsed = parseJsonResponse(res.content)
        return { ...res, parsed }
      }
      return res
    } catch (err) {
      errors.push(`openrouter(${effectiveOrCfg.model}#${attempt}): ${String(err.message || err).slice(0, 140)}`)
      if (attempt === 2) throw new Error(`All LLM providers failed: ${errors.join(' ; ')}`)
    }
  }
}
