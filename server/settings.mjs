// Centralized Folio Settings Service (SQLite-backed, Env-Override Locked, Hot Snapshot per Job)
// Precedence: Explicit Environment Variables > Persisted SQLite Overrides > Built-in Defaults.
// Never reads or returns raw API keys to the UI!

import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { pingProviderModel, resolveOpenCodeBin, resolveOpenRouterConfig } from './llm-client.mjs'

const execFileAsync = promisify(execFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

export const DEFAULT_IGNORED_TAGS = [
  '万物研究所',
  '科技猎手',
  '热点观察局',
  '人文历史档案馆',
  'AI IN ALL！',
  'AI IN ALL',
  'Hooxi_Official',
  'YouDub',
  '乐府',
  '哔哩哔哩',
  'B站'
]

export const DEFAULT_SETTINGS = {
  schemaVersion: 1,
  output: {
    language: 'zh-CN', // 'zh-CN' | 'en' | 'source'
    translateTitle: true,
    glossary: [], // Array of { term: string, translation: string }
    reuseTags: true,
    ignoredTags: [...DEFAULT_IGNORED_TAGS]
  },
  llm: {
    provider: 'opencode-go', // 'opencode-go' | 'openrouter'
    opencodeModel: 'opencode-go/deepseek-v4.1-flash',
    opencodeFallbackModel: 'opencode-go/gemini-4-argon',
    openrouterModel: 'google/gemini-3.8-flash',
    allowPaidFallback: true,
    temperature: 0.2,
    timeoutMs: 240000
  },
  media: {
    extractKeyframes: true,
    transcribeAudio: true,
    subtitleLanguages: ['zh', 'en', 'ja'],
    maxFrames: {
      short: 10,
      standard: 14,
      lecture: 20
    }
  }
}

function deepClone (obj) {
  return JSON.parse(JSON.stringify(obj))
}

function isSafeModelId (s) {
  return typeof s === 'string' && s.trim().length >= 1 && s.trim().length <= 160 && !/^[- ]/.test(s.trim()) && !/[\r\n\0]/.test(s)
}

export function normalizeGlossary (raw) {
  const list = Array.isArray(raw) ? raw : []
  const out = []
  const seen = new Set()
  for (const item of list) {
    let term = ''
    let translation = ''
    if (typeof item === 'string') {
      const sep = item.indexOf('=')
      if (sep < 1) continue
      term = item.slice(0, sep).trim()
      translation = item.slice(sep + 1).trim()
    } else if (item && typeof item === 'object') {
      term = String(item.term || '').trim()
      translation = String(item.translation || '').trim()
    }
    if (!term || !translation || term.length > 64 || translation.length > 80) continue
    const key = term.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ term, translation })
    if (out.length >= 50) break
  }
  return out
}

export function validateAndMergeSettings (base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('Settings patch must be a JSON object')
  }
  const next = deepClone(base)
  const errors = []

  if (patch.output !== undefined) {
    if (!patch.output || typeof patch.output !== 'object' || Array.isArray(patch.output)) {
      errors.push('output must be an object')
    } else {
      const o = patch.output
      if (o.language !== undefined) {
        if (!['zh-CN', 'en', 'source'].includes(o.language)) errors.push('output.language must be zh-CN, en, or source')
        else next.output.language = o.language
      }
      if (o.translateTitle !== undefined) {
        if (typeof o.translateTitle !== 'boolean') errors.push('output.translateTitle must be boolean')
        else next.output.translateTitle = o.translateTitle
      }
      if (o.reuseTags !== undefined) {
        if (typeof o.reuseTags !== 'boolean') errors.push('output.reuseTags must be boolean')
        else next.output.reuseTags = o.reuseTags
      }
      if (o.glossary !== undefined) {
        next.output.glossary = normalizeGlossary(o.glossary)
      }
      if (o.ignoredTags !== undefined) {
        if (!Array.isArray(o.ignoredTags)) errors.push('output.ignoredTags must be an array')
        else {
          next.output.ignoredTags = [...new Set(o.ignoredTags.map(t => String(t || '').trim()).filter(t => t && t.length <= 64))].slice(0, 100)
        }
      }
    }
  }

  if (patch.llm !== undefined) {
    if (!patch.llm || typeof patch.llm !== 'object' || Array.isArray(patch.llm)) {
      errors.push('llm must be an object')
    } else {
      const l = patch.llm
      if (l.provider !== undefined) {
        if (!['opencode-go', 'openrouter'].includes(l.provider)) errors.push('llm.provider must be opencode-go or openrouter')
        else next.llm.provider = l.provider
      }
      if (l.opencodeModel !== undefined) {
        if (!isSafeModelId(l.opencodeModel)) errors.push('llm.opencodeModel is invalid')
        else next.llm.opencodeModel = l.opencodeModel.trim()
      }
      if (l.opencodeFallbackModel !== undefined) {
        const v = String(l.opencodeFallbackModel || '').trim()
        if (v && !isSafeModelId(v)) errors.push('llm.opencodeFallbackModel is invalid')
        else next.llm.opencodeFallbackModel = v
      }
      if (l.openrouterModel !== undefined) {
        if (!isSafeModelId(l.openrouterModel)) errors.push('llm.openrouterModel is invalid')
        else next.llm.openrouterModel = l.openrouterModel.trim()
      }
      if (l.allowPaidFallback !== undefined) {
        if (typeof l.allowPaidFallback !== 'boolean') errors.push('llm.allowPaidFallback must be boolean')
        else next.llm.allowPaidFallback = l.allowPaidFallback
      }
      if (l.temperature !== undefined) {
        const n = Number(l.temperature)
        if (!Number.isFinite(n) || n < 0 || n > 1) errors.push('llm.temperature must be between 0 and 1')
        else next.llm.temperature = Math.round(n * 100) / 100
      }
      if (l.timeoutMs !== undefined) {
        const n = Math.round(Number(l.timeoutMs))
        if (!Number.isFinite(n) || n < 30000 || n > 600000) errors.push('llm.timeoutMs must be between 30000 and 600000')
        else next.llm.timeoutMs = n
      }
    }
  }

  if (patch.media !== undefined) {
    if (!patch.media || typeof patch.media !== 'object' || Array.isArray(patch.media)) {
      errors.push('media must be an object')
    } else {
      const m = patch.media
      if (m.extractKeyframes !== undefined) {
        if (typeof m.extractKeyframes !== 'boolean') errors.push('media.extractKeyframes must be boolean')
        else next.media.extractKeyframes = m.extractKeyframes
      }
      if (m.transcribeAudio !== undefined) {
        if (typeof m.transcribeAudio !== 'boolean') errors.push('media.transcribeAudio must be boolean')
        else next.media.transcribeAudio = m.transcribeAudio
      }
      if (m.subtitleLanguages !== undefined) {
        if (!Array.isArray(m.subtitleLanguages)) errors.push('media.subtitleLanguages must be an array')
        else {
          const langs = [...new Set(m.subtitleLanguages.map(s => String(s || '').trim().toLowerCase()).filter(s => /^[a-z]{2,3}(?:-[a-z0-9]{2,4})?$/.test(s)))].slice(0, 10)
          if (langs.length === 0) errors.push('media.subtitleLanguages must contain at least one valid language code')
          else next.media.subtitleLanguages = langs
        }
      }
      if (m.maxFrames !== undefined) {
        if (!m.maxFrames || typeof m.maxFrames !== 'object') errors.push('media.maxFrames must be an object')
        else {
          for (const tier of ['short', 'standard', 'lecture']) {
            if (m.maxFrames[tier] !== undefined) {
              const n = Math.round(Number(m.maxFrames[tier]))
              if (!Number.isFinite(n) || n < 1 || n > 30) errors.push(`media.maxFrames.${tier} must be 1..30`)
              else next.media.maxFrames[tier] = n
            }
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    const err = new Error(errors.join('; '))
    err.statusCode = 422
    err.details = errors
    throw err
  }
  return next
}

export class SettingsService {
  constructor (db, env = process.env) {
    this.db = db
    this.env = env
    this._modelsCache = { at: 0, models: [] }
  }

  _readStored () {
    const row = this.db.getSettingsRow()
    if (!row) return { stored: deepClone(DEFAULT_SETTINGS), revision: 1, updatedAt: '' }
    try {
      const parsed = JSON.parse(row.value_json || '{}')
      const merged = validateAndMergeSettings(DEFAULT_SETTINGS, parsed)
      return { stored: merged, revision: row.revision || 1, updatedAt: row.updated_at || '' }
    } catch {
      return { stored: deepClone(DEFAULT_SETTINGS), revision: row.revision || 1, updatedAt: row.updated_at || '' }
    }
  }

  _computeEnvOverrides () {
    const locked = {}
    const overrides = {}
    const e = this.env || {}

    if (e.LLM_API_KEY) {
      locked['llm.provider'] = 'LLM_API_KEY'
      overrides['llm.provider'] = 'custom'
    } else if (e.LLM_PROVIDER) {
      locked['llm.provider'] = 'LLM_PROVIDER'
      overrides['llm.provider'] = e.LLM_PROVIDER
    }
    if (e.OPENCODE_MODEL) {
      locked['llm.opencodeModel'] = 'OPENCODE_MODEL'
      overrides['llm.opencodeModel'] = e.OPENCODE_MODEL
    }
    if (e.OPENCODE_FALLBACK_MODEL) {
      locked['llm.opencodeFallbackModel'] = 'OPENCODE_FALLBACK_MODEL'
      overrides['llm.opencodeFallbackModel'] = e.OPENCODE_FALLBACK_MODEL
    }
    if (e.OPENROUTER_MODEL) {
      locked['llm.openrouterModel'] = 'OPENROUTER_MODEL'
      overrides['llm.openrouterModel'] = e.OPENROUTER_MODEL
    }
    if (e.FOLIO_EXTRACT_KEYFRAMES !== undefined && e.FOLIO_EXTRACT_KEYFRAMES !== '') {
      locked['media.extractKeyframes'] = 'FOLIO_EXTRACT_KEYFRAMES'
      overrides['media.extractKeyframes'] = e.FOLIO_EXTRACT_KEYFRAMES !== '0'
    }
    return { locked, overrides }
  }

  /**
   * Returns an immutable effective configuration snapshot for a single worker job or API call.
   */
  snapshot () {
    const { stored, revision, updatedAt } = this._readStored()
    const { locked, overrides } = this._computeEnvOverrides()
    const effective = deepClone(stored)

    if (overrides['llm.provider'] !== undefined) effective.llm.provider = overrides['llm.provider']
    if (overrides['llm.opencodeModel'] !== undefined) effective.llm.opencodeModel = overrides['llm.opencodeModel']
    if (overrides['llm.opencodeFallbackModel'] !== undefined) effective.llm.opencodeFallbackModel = overrides['llm.opencodeFallbackModel']
    if (overrides['llm.openrouterModel'] !== undefined) effective.llm.openrouterModel = overrides['llm.openrouterModel']
    if (overrides['media.extractKeyframes'] !== undefined) effective.media.extractKeyframes = overrides['media.extractKeyframes']

    return {
      settings: effective,
      revision,
      updatedAt,
      lockedFields: locked
    }
  }

  async getPublicState () {
    const snap = this.snapshot()
    const opencodeBin = await resolveOpenCodeBin()
    const orCfg = resolveOpenRouterConfig(snap.settings.llm.openrouterModel)
    const keyFileExists = fs.existsSync(path.join(ROOT_DIR, '.secrets', 'openrouter.key'))
    const openrouterSource = this.env.LLM_API_KEY
      ? 'LLM_API_KEY'
      : this.env.OPENROUTER_API_KEY
        ? 'OPENROUTER_API_KEY'
        : keyFileExists
          ? '.secrets/openrouter.key'
          : ''

    return {
      settings: snap.settings,
      defaults: deepClone(DEFAULT_SETTINGS),
      revision: snap.revision,
      updatedAt: snap.updatedAt,
      lockedFields: snap.lockedFields,
      credentials: {
        opencodeAvailable: Boolean(opencodeBin),
        openrouterConfigured: Boolean(orCfg),
        openrouterSource,
        customEnvOverride: Boolean(this.env.LLM_API_KEY)
      }
    }
  }

  update (patch, expectedRevision = null) {
    const current = this._readStored()
    if (expectedRevision !== null && Number(expectedRevision) !== current.revision) {
      const err = new Error('Settings were modified by another request; please reload')
      err.statusCode = 409
      throw err
    }
    const merged = validateAndMergeSettings(current.stored, patch)
    const saved = this.db.saveSettingsRow(merged, current.revision + 1)
    return { settings: merged, revision: saved.revision, updatedAt: saved.updated_at }
  }

  reset (section = 'all') {
    const current = this._readStored()
    const next = deepClone(current.stored)
    if (section === 'all' || !section) {
      return this.update(DEFAULT_SETTINGS)
    }
    if (['output', 'llm', 'media'].includes(section)) {
      next[section] = deepClone(DEFAULT_SETTINGS[section])
      const saved = this.db.saveSettingsRow(next, current.revision + 1)
      return { settings: next, revision: saved.revision, updatedAt: saved.updated_at }
    }
    const err = new Error(`Unknown settings section: ${section}`)
    err.statusCode = 400
    throw err
  }

  async discoverOpenCodeModels (forceRefresh = false) {
    const now = Date.now()
    if (!forceRefresh && this._modelsCache.models.length > 0 && now - this._modelsCache.at < 5 * 60 * 1000) {
      return this._modelsCache.models
    }
    const bin = await resolveOpenCodeBin()
    if (!bin) return []
    try {
      const { stdout } = await execFileAsync(bin, ['models'], { timeout: 10000, maxBuffer: 1024 * 1024 })
      const models = [...new Set(
        stdout.split(/\r?\n/)
          .map(l => l.trim())
          .filter(l => /^[a-z0-9_-]+\/[a-z0-9._-]+$/i.test(l))
      )]
      this._modelsCache = { at: now, models }
      return models
    } catch {
      return this._modelsCache.models
    }
  }

  async testModel ({ provider, model }) {
    const snap = this.snapshot().settings
    const resolvedProvider = provider || snap.llm.provider
    const resolvedModel = String(model || (resolvedProvider === 'openrouter' ? snap.llm.openrouterModel : snap.llm.opencodeModel)).trim()
    return pingProviderModel({ provider: resolvedProvider, model: resolvedModel, timeoutMs: 45000 })
  }
}
