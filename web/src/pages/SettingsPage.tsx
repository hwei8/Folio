import { useCallback, useEffect, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Lock, RefreshCw, RotateCcw } from 'lucide-react'
import { api, type AppSettings, type GlossaryEntry, type ModelTestResult, type SettingsState } from '../api'

interface SettingsPageProps {
  theme: 'paper' | 'dark'
  onToggleTheme: () => void
  serifMode: boolean
  onToggleSerif: () => void
}

function glossaryToText (list: GlossaryEntry[]): string {
  return (list || []).map(g => `${g.term} = ${g.translation}`).join('\n')
}

function parseGlossaryText (text: string): GlossaryEntry[] {
  const out: GlossaryEntry[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const sep = trimmed.indexOf('=') >= 0 ? trimmed.indexOf('=') : trimmed.indexOf('→')
    if (sep < 1) continue
    const term = trimmed.slice(0, sep).trim()
    const translation = trimmed.slice(sep + 1).trim()
    if (term && translation) out.push({ term, translation })
  }
  return out
}

export function SettingsPage ({ theme, onToggleTheme, serifMode, onToggleSerif }: SettingsPageProps) {
  const [state, setState] = useState<SettingsState | null>(null)
  const [loading, setLoading] = useState(true)
  const [saveNotice, setSaveNotice] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)

  // Local text drafts (saved on blur / button)
  const [glossaryDraft, setGlossaryDraft] = useState('')
  const [ignoredTagsDraft, setIgnoredTagsDraft] = useState('')
  const [subLangsDraft, setSubLangsDraft] = useState('')
  const [opencodeModelDraft, setOpencodeModelDraft] = useState('')
  const [opencodeFallbackDraft, setOpencodeFallbackDraft] = useState('')
  const [openrouterModelDraft, setOpenrouterModelDraft] = useState('')
  const [timeoutSecDraft, setTimeoutSecDraft] = useState('240')
  const [temperatureDraft, setTemperatureDraft] = useState('0.2')
  const [maxFramesDraft, setMaxFramesDraft] = useState({ short: '10', standard: '14', lecture: '20' })

  // Model discovery & direct connectivity tests
  const [availableModels, setAvailableModels] = useState<string[]>([])
  const [loadingModels, setLoadingModels] = useState(false)
  const [testResults, setTestResults] = useState<Record<string, ModelTestResult | { loading: true }>>({})

  const syncDrafts = useCallback((s: AppSettings) => {
    setGlossaryDraft(glossaryToText(s.output.glossary))
    setIgnoredTagsDraft((s.output.ignoredTags || []).join(', '))
    setSubLangsDraft((s.media.subtitleLanguages || []).join(', '))
    setOpencodeModelDraft(s.llm.opencodeModel || '')
    setOpencodeFallbackDraft(s.llm.opencodeFallbackModel || '')
    setOpenrouterModelDraft(s.llm.openrouterModel || '')
    setTimeoutSecDraft(String(Math.round((s.llm.timeoutMs || 240000) / 1000)))
    setTemperatureDraft(String(s.llm.temperature ?? 0.2))
    setMaxFramesDraft({
      short: String(s.media.maxFrames?.short ?? 10),
      standard: String(s.media.maxFrames?.standard ?? 14),
      lecture: String(s.media.maxFrames?.lecture ?? 20)
    })
  }, [])

  const loadSettings = useCallback(async () => {
    setLoading(true)
    setErrorMsg('')
    try {
      const res = await api.getSettings()
      setState(res)
      syncDrafts(res.settings)
    } catch (err) {
      setErrorMsg(String(err))
    } finally {
      setLoading(false)
    }
  }, [syncDrafts])

  const loadModels = useCallback(async (refresh = false) => {
    setLoadingModels(true)
    try {
      const res = await api.discoverModels(refresh)
      setAvailableModels(res.models || [])
    } catch {
      // ignore discovery error
    } finally {
      setLoadingModels(false)
    }
  }, [])

  useEffect(() => {
    void loadSettings()
    void loadModels(false)
  }, [loadSettings, loadModels])

  async function patchSettings (patch: Record<string, unknown>, label = '已保存') {
    if (!state) return
    setErrorMsg('')
    try {
      const next = await api.updateSettings(patch, state.revision)
      setState(next)
      syncDrafts(next.settings)
      setSaveNotice(label)
      setTimeout(() => setSaveNotice(prev => (prev === label ? '' : prev)), 2200)
    } catch (err) {
      setErrorMsg(String(err))
      void loadSettings()
    }
  }

  async function handleReset (section: 'all' | 'output' | 'llm' | 'media') {
    setErrorMsg('')
    try {
      const next = await api.resetSettings(section)
      setState(next)
      syncDrafts(next.settings)
      setSaveNotice('已恢复默认设置')
      setTimeout(() => setSaveNotice(''), 2500)
    } catch (err) {
      setErrorMsg(String(err))
    }
  }

  async function handleTestModel (key: string, provider: string, model: string) {
    if (!model.trim()) return
    setTestResults(prev => ({ ...prev, [key]: { loading: true } }))
    try {
      const res = await api.testModel({ provider, model: model.trim() })
      setTestResults(prev => ({ ...prev, [key]: res }))
    } catch (err) {
      setTestResults(prev => ({
        ...prev,
        [key]: { ok: false, provider, model, latencyMs: 0, error: String(err) }
      }))
    }
  }

  if (loading && !state) {
    return <div className="page-container" style={{ color: 'var(--ink-3)' }}>加载设置…</div>
  }
  if (!state) {
    return <div className="page-container" style={{ color: 'var(--danger)' }}>无法加载设置：{errorMsg}</div>
  }

  const s = state.settings
  const locked = state.lockedFields || {}
  const creds = state.credentials
  const isModified = JSON.stringify(s) !== JSON.stringify(state.defaults)

  const renderLock = (fieldPath: string) =>
    locked[fieldPath] ? (
      <span className="settings-badge-locked" title={`由启动环境变量 ${locked[fieldPath]} 锁定，网页修改不覆盖`}>
        <Lock size={11} /> 环境变量 {locked[fieldPath]}
      </span>
    ) : null

  const renderTestStatus = (key: string) => {
    const r = testResults[key]
    if (!r) return null
    if ('loading' in r) return <div className="settings-test-line muted">正在直接探测模型（跳过 Fallback）…</div>
    if (r.ok) {
      return (
        <div className="settings-test-line ok">
          <Check size={13} /> 可用 · {(r.latencyMs / 1000).toFixed(1)} 秒
        </div>
      )
    }
    return <div className="settings-test-line err">✗ 不可用：{r.error || '连接失败'}</div>
  }

  const opencodeGoModels = availableModels.filter(m => m.startsWith('opencode-go/'))
  const modelChoices = opencodeGoModels.length > 0 ? opencodeGoModels : availableModels

  return (
    <div className="page-container">
      <div className="reader-grid">
        {/* Left Anchor Nav */}
        <nav className="reader-toc">
          <div className="eyebrow" style={{ padding: '0 8px 6px' }}>设置目录</div>
          <a href="#sec-language" className="toc-item">内容与语言</a>
          <a href="#sec-model" className="toc-item">模型与成本</a>
          <a href="#sec-media" className="toc-item">视频与媒体</a>
          <a href="#sec-workbench" className="toc-item">标签与工作台</a>
          <a href="#sec-advanced" className="toc-item" onClick={() => setAdvancedOpen(true)}>高级参数</a>
        </nav>

        {/* Main 680px Settings Column */}
        <div className="reader-column">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
            <div>
              <h1 className="article-title" style={{ marginTop: 0, marginBottom: 6 }}>设置</h1>
              <p className="settings-lead">
                即时保存到本地 SQLite，对之后的采集和「重新生成」生效，无需重启服务；已有卡片不会自动改写。
              </p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              {saveNotice && (
                <span className="settings-saved-pill">
                  <Check size={13} /> {saveNotice}
                </span>
              )}
              {isModified && (
                <button
                  type="button"
                  className="icon-btn bordered"
                  onClick={() => void handleReset('all')}
                  title="将全部服务端设置恢复为默认值"
                >
                  <RotateCcw size={13} /> 恢复默认
                </button>
              )}
            </div>
          </div>

          {errorMsg && (
            <div className="stale-notice" style={{ color: 'var(--danger)' }}>
              <span>⚠ {errorMsg}</span>
            </div>
          )}

          {/* ── 1. 内容与语言 ──────────────────────────────────────────────── */}
          <section id="sec-language" className="settings-section">
            <h2 className="settings-heading">内容与语言</h2>

            <div className="settings-row">
              <div className="settings-label-col">
                <div className="settings-label">输出语言</div>
                <div className="settings-help">
                  标题、导读与正文统一使用此语言；外语引语逐字保留原文并附译文，提示词与命令放行内代码原样保留。
                </div>
              </div>
              <div className="settings-control-col">
                <div className="seg-control">
                  {([
                    ['zh-CN', '简体中文'],
                    ['en', 'English'],
                    ['source', '保持原文']
                  ] as const).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={`seg-btn ${s.output.language === val ? 'active' : ''}`}
                      onClick={() => void patchSettings({ output: { language: val } }, `输出语言已设为 ${label}`)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-label-col">
                <div className="settings-label">翻译外语标题</div>
                <div className="settings-help">开启后将外语标题译为目标语言，同时在标题下方静默保留原标题，搜索两者均可命中。</div>
              </div>
              <div className="settings-control-col">
                <div className="seg-control">
                  <button
                    type="button"
                    className={`seg-btn ${s.output.translateTitle ? 'active' : ''}`}
                    disabled={s.output.language === 'source'}
                    onClick={() => void patchSettings({ output: { translateTitle: true } })}
                  >
                    开启
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${!s.output.translateTitle ? 'active' : ''}`}
                    disabled={s.output.language === 'source'}
                    onClick={() => void patchSettings({ output: { translateTitle: false } })}
                  >
                    保留原题
                  </button>
                </div>
              </div>
            </div>

            <div className="settings-row stack">
              <div className="settings-label-col">
                <div className="settings-label">固定译法词表（最多 50 条）</div>
                <div className="settings-help">
                  每行一条 <code>原词 = 译法</code>；仅当当前文章/字幕出现该词时才自动注入提示词，避免浪费上下文。
                </div>
              </div>
              <textarea
                className="settings-textarea"
                rows={4}
                value={glossaryDraft}
                onChange={e => setGlossaryDraft(e.target.value)}
                onBlur={() => {
                  const parsed = parseGlossaryText(glossaryDraft)
                  if (JSON.stringify(parsed) !== JSON.stringify(s.output.glossary)) {
                    void patchSettings({ output: { glossary: parsed } }, `已保存 ${parsed.length} 条固定译法`)
                  }
                }}
                placeholder={'Harness = 执行环境\nADetailer = ADetailer（保留原文）'}
              />
            </div>
          </section>

          {/* ── 2. 模型与成本 ──────────────────────────────────────────────── */}
          <section id="sec-model" className="settings-section">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
              <h2 className="settings-heading" style={{ margin: 0 }}>模型与成本</h2>
              <button
                type="button"
                className="icon-btn bordered"
                disabled={loadingModels}
                onClick={() => void loadModels(true)}
                title="重新扫描本地 opencode models 列表"
              >
                <RefreshCw size={12} /> {loadingModels ? '刷新中…' : '刷新模型列表'}
              </button>
            </div>

            <div className="settings-row">
              <div className="settings-label-col">
                <div className="settings-label">首选推理渠道 {renderLock('llm.provider')}</div>
                <div className="settings-help">
                  OpenCode Go 走本地订阅套餐（{creds.opencodeAvailable ? 'CLI 已就绪' : '未检测到 opencode CLI'}）；OpenRouter 按量计费。
                </div>
              </div>
              <div className="settings-control-col">
                <div className="seg-control">
                  <button
                    type="button"
                    className={`seg-btn ${s.llm.provider === 'opencode-go' ? 'active' : ''}`}
                    disabled={Boolean(locked['llm.provider'])}
                    onClick={() => void patchSettings({ llm: { provider: 'opencode-go' } })}
                  >
                    OpenCode Go
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${s.llm.provider === 'openrouter' ? 'active' : ''}`}
                    disabled={Boolean(locked['llm.provider'])}
                    onClick={() => void patchSettings({ llm: { provider: 'openrouter' } })}
                  >
                    OpenRouter
                  </button>
                </div>
              </div>
            </div>

            <div className="settings-row stack">
              <div className="settings-label-col">
                <div className="settings-label">OpenCode 主模型 {renderLock('llm.opencodeModel')}</div>
                <div className="settings-help">默认优先使用此模型生成卡片。可从下拉建议选择或直接输入模型 ID。</div>
              </div>
              <div className="settings-inline-group">
                <input
                  className="input-inline"
                  style={{ flex: 1 }}
                  list="folio-opencode-models"
                  disabled={Boolean(locked['llm.opencodeModel'])}
                  value={opencodeModelDraft}
                  onChange={e => setOpencodeModelDraft(e.target.value)}
                  onBlur={() => {
                    const v = opencodeModelDraft.trim()
                    if (v && v !== s.llm.opencodeModel) void patchSettings({ llm: { opencodeModel: v } })
                  }}
                />
                <button
                  type="button"
                  className="icon-btn bordered"
                  onClick={() => void handleTestModel('primary', 'opencode-go', opencodeModelDraft)}
                >
                  测试
                </button>
              </div>
              {renderTestStatus('primary')}
            </div>

            <div className="settings-row stack">
              <div className="settings-label-col">
                <div className="settings-label">OpenCode 备用模型 {renderLock('llm.opencodeFallbackModel')}</div>
                <div className="settings-help">主模型限流、超时或包含多模态关键帧图片时自动切换。留空则跳过。</div>
              </div>
              <div className="settings-inline-group">
                <input
                  className="input-inline"
                  style={{ flex: 1 }}
                  list="folio-opencode-models"
                  disabled={Boolean(locked['llm.opencodeFallbackModel'])}
                  value={opencodeFallbackDraft}
                  onChange={e => setOpencodeFallbackDraft(e.target.value)}
                  onBlur={() => {
                    const v = opencodeFallbackDraft.trim()
                    if (v !== s.llm.opencodeFallbackModel) void patchSettings({ llm: { opencodeFallbackModel: v } })
                  }}
                />
                <button
                  type="button"
                  className="icon-btn bordered"
                  disabled={!opencodeFallbackDraft.trim()}
                  onClick={() => void handleTestModel('fallback', 'opencode-go', opencodeFallbackDraft)}
                >
                  测试
                </button>
              </div>
              {renderTestStatus('fallback')}
              <datalist id="folio-opencode-models">
                {modelChoices.map(m => <option key={m} value={m} />)}
              </datalist>
            </div>

            <div className="settings-row">
              <div className="settings-label-col">
                <div className="settings-label">付费后备（OpenRouter）</div>
                <div className="settings-help">
                  关闭后，当 OpenCode 模型失败时直接报错，绝不静默消耗 OpenRouter 按量余额。
                  <br />
                  密钥状态（只读）：<strong>{creds.openrouterConfigured ? `已配置（${creds.openrouterSource}）` : '未配置'}</strong>
                </div>
              </div>
              <div className="settings-control-col">
                <div className="seg-control">
                  <button
                    type="button"
                    className={`seg-btn ${s.llm.allowPaidFallback ? 'active' : ''}`}
                    onClick={() => void patchSettings({ llm: { allowPaidFallback: true } })}
                  >
                    允许
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${!s.llm.allowPaidFallback ? 'active' : ''}`}
                    onClick={() => void patchSettings({ llm: { allowPaidFallback: false } })}
                  >
                    关闭
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* ── 3. 视频与媒体 ──────────────────────────────────────────────── */}
          <section id="sec-media" className="settings-section">
            <h2 className="settings-heading">视频与媒体</h2>

            <div className="settings-row">
              <div className="settings-label-col">
                <div className="settings-label">提取视频关键帧 {renderLock('media.extractKeyframes')}</div>
                <div className="settings-help">自动抽取高信息密度 PPT、代码与图表帧（WebP），关闭可大幅提速纯口播视频。</div>
              </div>
              <div className="settings-control-col">
                <div className="seg-control">
                  <button
                    type="button"
                    className={`seg-btn ${s.media.extractKeyframes ? 'active' : ''}`}
                    disabled={Boolean(locked['media.extractKeyframes'])}
                    onClick={() => void patchSettings({ media: { extractKeyframes: true } })}
                  >
                    开启
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${!s.media.extractKeyframes ? 'active' : ''}`}
                    disabled={Boolean(locked['media.extractKeyframes'])}
                    onClick={() => void patchSettings({ media: { extractKeyframes: false } })}
                  >
                    关闭
                  </button>
                </div>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-label-col">
                <div className="settings-label">无字幕时云端音频转写</div>
                <div className="settings-help">遇到无平台字幕的 B站视频时，提取 32kbps 音频调用 OpenRouter 转写（按量计费）。</div>
              </div>
              <div className="settings-control-col">
                <div className="seg-control">
                  <button
                    type="button"
                    className={`seg-btn ${s.media.transcribeAudio ? 'active' : ''}`}
                    onClick={() => void patchSettings({ media: { transcribeAudio: true } })}
                  >
                    开启
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${!s.media.transcribeAudio ? 'active' : ''}`}
                    onClick={() => void patchSettings({ media: { transcribeAudio: false } })}
                  >
                    关闭
                  </button>
                </div>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-label-col">
                <div className="settings-label">字幕语言优先级</div>
                <div className="settings-help">抓取 YouTube 等多语种字幕时的首选顺序（逗号分隔，如 <code>zh, en, ja</code>）。</div>
              </div>
              <div className="settings-control-col">
                <input
                  className="input-inline"
                  style={{ width: 200 }}
                  value={subLangsDraft}
                  onChange={e => setSubLangsDraft(e.target.value)}
                  onBlur={() => {
                    const arr = subLangsDraft.split(/[,，\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean)
                    if (arr.length > 0 && JSON.stringify(arr) !== JSON.stringify(s.media.subtitleLanguages)) {
                      void patchSettings({ media: { subtitleLanguages: arr } })
                    }
                  }}
                />
              </div>
            </div>
          </section>

          {/* ── 4. 标签与工作台 ─────────────────────────────────────────────── */}
          <section id="sec-workbench" className="settings-section">
            <h2 className="settings-heading">标签与工作台</h2>

            <div className="settings-row">
              <div className="settings-label-col">
                <div className="settings-label">自动标签策略</div>
                <div className="settings-help">优先复用卡片库现有高频标签可保持词表整洁，减少同义标签分裂。</div>
              </div>
              <div className="settings-control-col">
                <div className="seg-control">
                  <button
                    type="button"
                    className={`seg-btn ${s.output.reuseTags ? 'active' : ''}`}
                    onClick={() => void patchSettings({ output: { reuseTags: true } })}
                  >
                    优先复用已有
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${!s.output.reuseTags ? 'active' : ''}`}
                    onClick={() => void patchSettings({ output: { reuseTags: false } })}
                  >
                    自由生成
                  </button>
                </div>
              </div>
            </div>

            <div className="settings-row stack">
              <div className="settings-label-col">
                <div className="settings-label">屏蔽噪声标签</div>
                <div className="settings-help">逗号分隔。采集和卡片库 Tag 筛选时自动过滤这些平台活动名或无意义标签。</div>
              </div>
              <textarea
                className="settings-textarea"
                rows={3}
                value={ignoredTagsDraft}
                onChange={e => setIgnoredTagsDraft(e.target.value)}
                onBlur={() => {
                  const arr = [...new Set(ignoredTagsDraft.split(/[,，\n]+/).map(x => x.trim()).filter(Boolean))]
                  if (JSON.stringify(arr) !== JSON.stringify(s.output.ignoredTags)) {
                    void patchSettings({ output: { ignoredTags: arr } })
                  }
                }}
              />
            </div>

            <div className="settings-row">
              <div className="settings-label-col">
                <div className="settings-label">
                  外观主题 <span className="settings-badge-local">仅当前浏览器</span>
                </div>
                <div className="settings-help">Paper 纸感亮色或 Graphite 暗色主题，保存在当前浏览器本地。</div>
              </div>
              <div className="settings-control-col">
                <div className="seg-control">
                  <button type="button" className={`seg-btn ${theme === 'paper' ? 'active' : ''}`} onClick={() => theme !== 'paper' && onToggleTheme()}>
                    Paper 纸感
                  </button>
                  <button type="button" className={`seg-btn ${theme === 'dark' ? 'active' : ''}`} onClick={() => theme !== 'dark' && onToggleTheme()}>
                    Graphite 暗色
                  </button>
                </div>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-label-col">
                <div className="settings-label">
                  阅读正文字体 <span className="settings-badge-local">仅当前浏览器</span>
                </div>
                <div className="settings-help">切换长文与卡片阅读区的衬线宋体或无衬线默认字体。</div>
              </div>
              <div className="settings-control-col">
                <div className="seg-control">
                  <button type="button" className={`seg-btn ${!serifMode ? 'active' : ''}`} onClick={() => serifMode && onToggleSerif()}>
                    默认无衬线
                  </button>
                  <button type="button" className={`seg-btn ${serifMode ? 'active' : ''}`} onClick={() => !serifMode && onToggleSerif()}>
                    宋体阅读
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* ── 5. 高级参数（默认折叠） ─────────────────────────────────────── */}
          <section id="sec-advanced" className="settings-section">
            <button
              type="button"
              className="settings-collapse-btn"
              onClick={() => setAdvancedOpen(v => !v)}
            >
              {advancedOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              <span>高级参数</span>
              <span style={{ fontSize: 12, color: 'var(--ink-3)', fontWeight: 400 }}>
                每档帧数上限 · 模型超时 · OpenRouter 模型 · Temperature
              </span>
            </button>

            {advancedOpen && (
              <div style={{ marginTop: 12 }}>
                <div className="settings-row stack">
                  <div className="settings-label-col">
                    <div className="settings-label">OpenRouter 后备模型 ID {renderLock('llm.openrouterModel')}</div>
                    <div className="settings-help">开启付费后备或选择 OpenRouter 渠道时使用的模型。</div>
                  </div>
                  <div className="settings-inline-group">
                    <input
                      className="input-inline"
                      style={{ flex: 1 }}
                      disabled={Boolean(locked['llm.openrouterModel'])}
                      value={openrouterModelDraft}
                      onChange={e => setOpenrouterModelDraft(e.target.value)}
                      onBlur={() => {
                        const v = openrouterModelDraft.trim()
                        if (v && v !== s.llm.openrouterModel) void patchSettings({ llm: { openrouterModel: v } })
                      }}
                    />
                    <button
                      type="button"
                      className="icon-btn bordered"
                      disabled={!creds.openrouterConfigured}
                      onClick={() => void handleTestModel('openrouter', 'openrouter', openrouterModelDraft)}
                    >
                      测试
                    </button>
                  </div>
                  {renderTestStatus('openrouter')}
                </div>

                <div className="settings-row">
                  <div className="settings-label-col">
                    <div className="settings-label">每档最大关键帧数（短 / 中 / 长课）</div>
                    <div className="settings-help">分别对应精炼卡片、深度笔记、长课讲义（范围 1–30）。</div>
                  </div>
                  <div className="settings-control-col" style={{ display: 'flex', gap: 6 }}>
                    {(['short', 'standard', 'lecture'] as const).map(tier => (
                      <input
                        key={tier}
                        type="number"
                        min={1}
                        max={30}
                        className="input-inline"
                        style={{ width: 64, minWidth: 0, textAlign: 'center' }}
                        value={maxFramesDraft[tier]}
                        onChange={e => setMaxFramesDraft(prev => ({ ...prev, [tier]: e.target.value }))}
                        onBlur={() => {
                          const n = Number(maxFramesDraft[tier])
                          if (Number.isFinite(n) && n >= 1 && n <= 30 && n !== s.media.maxFrames[tier]) {
                            void patchSettings({ media: { maxFrames: { [tier]: Math.round(n) } } })
                          }
                        }}
                        title={tier === 'short' ? '短视频' : tier === 'standard' ? '中长视频' : '长课讲义'}
                      />
                    ))}
                  </div>
                </div>

                <div className="settings-row">
                  <div className="settings-label-col">
                    <div className="settings-label">单次模型超时（秒）</div>
                    <div className="settings-help">长视频或大文章单次调用最长等待时间（30–600 秒，默认 240）。</div>
                  </div>
                  <div className="settings-control-col">
                    <input
                      type="number"
                      min={30}
                      max={600}
                      className="input-inline"
                      style={{ width: 96, minWidth: 0 }}
                      value={timeoutSecDraft}
                      onChange={e => setTimeoutSecDraft(e.target.value)}
                      onBlur={() => {
                        const ms = Math.round(Number(timeoutSecDraft) * 1000)
                        if (Number.isFinite(ms) && ms >= 30000 && ms <= 600000 && ms !== s.llm.timeoutMs) {
                          void patchSettings({ llm: { timeoutMs: ms } })
                        }
                      }}
                    />
                  </div>
                </div>

                <div className="settings-row">
                  <div className="settings-label-col">
                    <div className="settings-label">生成温度（Temperature）</div>
                    <div className="settings-help">越低越忠实稳定（0.0–1.0，默认 0.2）。</div>
                  </div>
                  <div className="settings-control-col">
                    <input
                      type="number"
                      step="0.05"
                      min={0}
                      max={1}
                      className="input-inline"
                      style={{ width: 96, minWidth: 0 }}
                      value={temperatureDraft}
                      onChange={e => setTemperatureDraft(e.target.value)}
                      onBlur={() => {
                        const t = Number(temperatureDraft)
                        if (Number.isFinite(t) && t >= 0 && t <= 1 && t !== s.llm.temperature) {
                          void patchSettings({ llm: { temperature: t } })
                        }
                      }}
                    />
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
