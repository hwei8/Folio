export type SourceKind = 'video' | 'discussion' | 'thread' | 'article'

export interface TopicSummary {
  slug: string
  title: string
  description: string
  thesisLead: string
  volatility: 'fast' | 'evergreen'
  include: string
  exclude: string
  sourceOldest: string
  sourceNewest: string
  compiledAt: string
  lastChange: string
  lastGateError: string
  sourceCount: number
  unadoptedCount: number
  sourceIds: string[]
  unadoptedSources: { id: string; reason: string }[]
}

export interface TopicRefItem {
  num: number
  id: string
  kind: SourceKind
  title: string
  author: string
  published: string
  capturedAt?: string
  duration: string
  tldr: string
  url: string
}

export interface TopicDetail extends TopicSummary {
  body: string
  refs: TopicRefItem[]
}

export interface WikiTreeNode {
  type: 'folder' | 'page'
  path: string
  indexPath?: string
  title: string
  description?: string
  order?: number
  pageCount?: number
  updatedAt?: string
  tags?: string[]
  children?: WikiTreeNode[]
}

export interface WikiOutboundLink {
  kind: 'wiki' | 'source' | 'missing'
  rawTarget: string
  target: string
  label: string
}

export interface WikiBacklink {
  fromPath: string
  fromTitle: string
  snippet: string
}

export interface WikiChildCard {
  type: 'folder' | 'page'
  path: string
  folderPath?: string
  title: string
  excerpt: string
  pageCount?: number
  updatedAt?: string
}

export interface WikiPageDetail {
  path: string
  folder: string
  isIndex: boolean
  title: string
  description: string
  tags: string[]
  updatedAt: string
  meta: Record<string, unknown>
  body: string
  raw: string
  breadcrumbs: { title: string; path: string }[]
  children: WikiChildCard[]
  outboundLinks: WikiOutboundLink[]
  backlinks: WikiBacklink[]
  refs: TopicRefItem[]
}

export interface TagCount {
  name: string
  count: number
}

export function wikiHref (relPath: string): string {
  const clean = String(relPath || '').replace(/^\/+|\/+$/g, '')
  if (!clean) return '/wiki'
  return `/wiki/${clean.split('/').map(encodeURIComponent).join('/')}`
}

export interface SourceSummary {
  id: string
  kind: SourceKind
  platform: string
  title: string
  originalTitle?: string
  outputLanguage?: string
  hasEvidence?: boolean
  author: string
  published: string
  capturedAt?: string
  duration: string
  readMinutes: number
  commentCount: number
  score: number
  tweetCount: number
  tldr: string
  topics: string[]
  tags: string[]
  quality: string
  thumbnail: string
}

export interface UnifiedCard {
  id: string
  schemaVersion: number
  kind: SourceKind
  platform: string
  title: string
  originalTitle?: string
  outputLanguage?: 'zh-CN' | 'en' | 'source' | string
  hasEvidence?: boolean
  author: string
  published: string
  duration?: string
  readMinutes?: number
  commentCount?: number
  analyzedCommentCount?: number
  score?: number
  tweetCount?: number
  siteName?: string
  url: string
  quality: string
  warnings?: string[]
  tldr?: string
  topics: string[]
  tags?: string[]
  markdown?: string
  proseMarkdown?: string
  // Video v2
  depthTier?: 'short' | 'standard' | 'lecture'
  proseChars?: number
  llmModel?: string
  guide?: string
  guideChars?: number
  restoredTranscript?: boolean
  takeaways?: { text: string; sectionIndex?: number }[]
  data_points?: { metric: string; value: string; context?: string; t?: number | null }[]
  timeline?: { t: number; title: string; gist?: string }[]
  sections?: { heading: string; t_start?: number; prose: string; frames?: string[]; p?: number[] }[]
  frames?: { id: string; t: number; caption: string; assetPath: string }[]
  qa?: { q: string; a: string; t?: number | null }[]
  limits?: string
  skipped?: string[]
  // Reddit v2
  verdict?: { text: string; consensus: string }
  op?: { summary: string; quote?: string; quoteTranslation?: string }
  stances?: {
    label: string
    argument: string
    weightPct?: number
    evidence?: { c: string; author?: string; score?: number; permalink?: string; quote: string; translation?: string }[]
  }[]
  strongest_counter?: { c?: string; author?: string; score?: number; permalink?: string; why: string } | null
  practical?: { text: string; c?: string }[]
  open_questions?: string[]
  // X Thread v2
  thesis?: string | { text: string; supports?: string[] }
  chain?: { heading?: string; prose: string; refs?: number[] }[]
  self_reported?: { text: string; refs?: number[] }[]
  resources?: { title?: string; url: string; refs?: number[] }[]
  replies?: { id?: string; kind?: string; text: string }[]
  // Article v2
  quotes?: { text: string; translation?: string; p?: number }[]
  data?: { value: string; context: string; as_of?: string; p?: number }[]
  stance?: string
}

export interface GlossaryEntry {
  term: string
  translation: string
}

export interface AppSettings {
  schemaVersion: number
  output: {
    language: 'zh-CN' | 'en' | 'source'
    translateTitle: boolean
    glossary: GlossaryEntry[]
    reuseTags: boolean
    ignoredTags: string[]
  }
  llm: {
    provider: 'opencode-go' | 'openrouter' | string
    opencodeModel: string
    opencodeFallbackModel: string
    openrouterModel: string
    allowPaidFallback: boolean
    temperature: number
    timeoutMs: number
  }
  media: {
    extractKeyframes: boolean
    transcribeAudio: boolean
    subtitleLanguages: string[]
    maxFrames: {
      short: number
      standard: number
      lecture: number
    }
  }
}

export interface SettingsState {
  settings: AppSettings
  defaults: AppSettings
  revision: number
  updatedAt: string
  lockedFields: Record<string, string>
  credentials: {
    opencodeAvailable: boolean
    openrouterConfigured: boolean
    openrouterSource: string
    customEnvOverride: boolean
  }
}

export interface ModelTestResult {
  ok: boolean
  provider: string
  model: string
  latencyMs: number
  error?: string
}

export interface JobItem {
  id: string
  captureId: string
  sourceId: string
  operation?: 'capture' | 'regenerate'
  kind: SourceKind
  platform: string
  url: string
  title: string
  pinTopic: string
  captureStatus: string
  wikiStatus: string
  stageMessage: string
  progress: number
  warnings: string[]
  errorMessage: string
  createdAt: string
  updatedAt: string
}

export interface SearchResponse {
  topics: { slug: string; title: string; tldr: string; snippet: string }[]
  sources: SourceSummary[]
  hits: { id: string; kind: SourceKind; title: string; author: string; snippet: string; timestampSec: number | null }[]
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) }
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
  return data as T
}

export const api = {
  getWikiTree: () => reqJson<{ tree: WikiTreeNode[]; totalPages: number; totalFolders: number; pages: { path: string; folder: string; isIndex: boolean; title: string; description: string; excerpt: string; tags: string[]; updatedAt: string }[] }>('/api/v1/wiki/tree'),
  getWikiPage: (relPath: string) => reqJson<{ page: WikiPageDetail }>(`/api/v1/wiki/page?path=${encodeURIComponent(relPath)}`),
  saveWikiPage: (body: { path: string; title?: string; description?: string; tags?: string[]; content?: string; rawMarkdown?: string }) =>
    reqJson<{ ok: boolean; path: string }>('/api/v1/wiki/page', { method: 'POST', body: JSON.stringify(body) }),
  deleteWikiPage: (relPath: string) =>
    reqJson<{ ok: boolean; path: string }>(`/api/v1/wiki/page?path=${encodeURIComponent(relPath)}`, { method: 'DELETE' }),

  getTopics: () => reqJson<{ topics: TopicSummary[] }>('/api/v1/topics'),
  getTopic: (slug: string) => reqJson<{ topic: TopicDetail }>(`/api/v1/topics/${encodeURIComponent(slug)}`),
  createTopic: (body: { title: string; description: string; volatility: 'fast' | 'evergreen'; include?: string; exclude?: string }) =>
    reqJson<{ topic: TopicSummary }>('/api/v1/topics', { method: 'POST', body: JSON.stringify(body) }),
  recompileTopic: (slug: string) =>
    reqJson<{ ok: boolean }>(`/api/v1/topics/${encodeURIComponent(slug)}/recompile`, { method: 'POST' }),

  getSources: (params: Record<string, string | number | undefined> = {}) => {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') qs.set(k, String(v))
    }
    return reqJson<{ total: number; counts: Record<string, number>; tags: TagCount[]; items: SourceSummary[] }>(`/api/v1/sources?${qs}`)
  },
  getSource: (id: string) => reqJson<{ source: UnifiedCard }>(`/api/v1/sources/${encodeURIComponent(id)}`),
  regenerateSource: (id: string, preserveTags = true) =>
    reqJson<{ job: JobItem; sourceId: string }>(`/api/v1/sources/${encodeURIComponent(id)}/regenerate`, {
      method: 'POST',
      body: JSON.stringify({ preserveTags })
    }),
  deleteSource: (id: string) => reqJson<{ ok: boolean; id: string }>(`/api/v1/sources/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getSettings: () => reqJson<SettingsState>('/api/v1/settings'),
  updateSettings: (settings: Partial<AppSettings> | Record<string, unknown>, revision?: number) =>
    reqJson<SettingsState>('/api/v1/settings', {
      method: 'PATCH',
      body: JSON.stringify({ settings, revision })
    }),
  resetSettings: (section: 'all' | 'output' | 'llm' | 'media' = 'all') =>
    reqJson<SettingsState>('/api/v1/settings/reset', {
      method: 'POST',
      body: JSON.stringify({ section })
    }),
  discoverModels: (refresh = false) =>
    reqJson<{ models: string[] }>(`/api/v1/settings/models${refresh ? '?refresh=1' : ''}`),
  testModel: (body: { provider: string; model: string }) =>
    reqJson<ModelTestResult>('/api/v1/settings/test', {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  setSourceTags: (id: string, tags: string[]) =>
    reqJson<{ ok: boolean; id: string; tags: string[] }>(`/api/v1/sources/${encodeURIComponent(id)}/tags`, {
      method: 'POST',
      body: JSON.stringify({ tags })
    }),
  setSourceTopics: (id: string, topics: string[]) =>
    reqJson<{ ok: boolean; topics: string[] }>(`/api/v1/sources/${encodeURIComponent(id)}/topics`, {
      method: 'POST',
      body: JSON.stringify({ topics })
    }),

  submitCapture: (body: { url: string; pinTopic?: string; force?: boolean }) =>
    reqJson<{ alreadyExists?: boolean; sourceId: string; title?: string; job?: JobItem }>('/api/v1/captures', {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  getJobs: () => reqJson<{ jobs: JobItem[] }>('/api/v1/jobs?limit=50'),
  retryJob: (id: string) => reqJson<{ job: JobItem }>(`/api/v1/jobs/${encodeURIComponent(id)}/retry`, { method: 'POST' }),
  deleteJob: (id: string) => reqJson<{ ok: boolean }>(`/api/v1/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  clearFailedJobs: () => reqJson<{ ok: boolean; deleted: number }>('/api/v1/jobs', { method: 'DELETE' }),

  search: (q: string, kind = '', topic = '') => {
    const qs = new URLSearchParams({ q })
    if (kind) qs.set('kind', kind)
    if (topic) qs.set('topic', topic)
    return reqJson<SearchResponse>(`/api/v1/search?${qs}`)
  }
}

export function formatTime (sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
}

export function kindLabel (kind: SourceKind): string {
  if (kind === 'video') return '视频'
  if (kind === 'discussion') return 'Reddit'
  if (kind === 'thread') return '推文串'
  return '长文'
}
