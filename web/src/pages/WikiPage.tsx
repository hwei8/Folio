import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { RefreshCw, X } from 'lucide-react'
import { api, type TopicDetail } from '../api'
import { extractHeadings, MarkdownRenderer } from '../components/MarkdownRenderer'

interface WikiPageProps {
  onPeekSource: (id: string) => void
  serifMode: boolean
  onToggleSerif: () => void
  onRefreshTopics: () => void
}

export function WikiPage ({ onPeekSource, serifMode, onToggleSerif, onRefreshTopics }: WikiPageProps) {
  const { slug } = useParams<{ slug: string }>()
  const [topic, setTopic] = useState<TopicDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [showChange, setShowChange] = useState(false)
  const [showUnadopted, setShowUnadopted] = useState(false)
  const [recompiling, setRecompiling] = useState(false)
  const [dismissedKey, setDismissedKey] = useState<string>(() => localStorage.getItem('folio_dismissed_stale') || '')

  useEffect(() => {
    if (!slug) return
    setLoading(true)
    api.getTopic(slug)
      .then(r => setTopic(r.topic))
      .catch(() => setTopic(null))
      .finally(() => setLoading(false))
  }, [slug])

  if (loading) return <div className="page-container" style={{ color: 'var(--ink-3)' }}>加载专题手册…</div>
  if (!topic) return <div className="page-container">未找到该专题词条。</div>

  const headings = extractHeadings(topic.body || '')
  const staleKey = `${topic.slug}@${topic.sourceNewest}`
  const daysOld = /^\d{4}-\d{2}-\d{2}$/.test(topic.sourceNewest || '')
    ? Math.floor((Date.now() - new Date(`${topic.sourceNewest}T00:00:00Z`).getTime()) / 86400000)
    : 0
  const showStale = topic.volatility === 'fast' && daysOld >= 180 && !dismissedKey.split(',').includes(staleKey)

  function dismissStale () {
    const next = [...new Set([...dismissedKey.split(',').filter(Boolean), staleKey])].join(',')
    localStorage.setItem('folio_dismissed_stale', next)
    setDismissedKey(next)
  }

  async function handleRecompile () {
    if (!topic) return
    setRecompiling(true)
    try {
      await api.recompileTopic(topic.slug)
      setTimeout(() => {
        api.getTopic(topic.slug).then(r => setTopic(r.topic)).catch(() => {})
        onRefreshTopics()
        setRecompiling(false)
      }, 2500)
    } catch {
      setRecompiling(false)
    }
  }

  return (
    <div className="page-container">
      <div className="reader-topbar">
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--ink-3)' }}>
          专题手册 · {topic.volatility === 'fast' ? '⚡ 快变' : '🌲 常青'} · 来源覆盖 {topic.sourceOldest || '—'} ~ {topic.sourceNewest || '—'}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button type="button" className="icon-btn bordered" onClick={onToggleSerif} title="切换衬线/无衬线阅读">
            Aa {serifMode ? '宋体' : '默认'}
          </button>
          <button type="button" className="icon-btn bordered" onClick={() => void handleRecompile()} disabled={recompiling}>
            <RefreshCw size={13} /> {recompiling ? '重编中…' : '重新编译'}
          </button>
        </div>
      </div>

      <div className="reader-grid">
        <nav className="reader-toc" aria-label="章节目录">
          <div className="eyebrow" style={{ padding: '0 8px 6px' }}>目录</div>
          {headings.filter(h => h.text !== '参考来源' && h.text !== '未改动正文的印证来源').map(h => (
            <a key={h.id} href={`#${h.id}`} className="toc-item" style={{ paddingLeft: h.level === 3 ? 16 : 8 }}>
              {h.text}
            </a>
          ))}
          <a href="#wiki-refs" className="toc-item">参考来源 ({topic.refs.length})</a>
        </nav>

        <article className={`reader-column ${serifMode ? 'serif-mode' : ''}`}>
          <h1 className="display-title">{topic.title}</h1>
          {topic.description && <p style={{ color: 'var(--ink-2)', fontSize: 15, margin: '0 0 12px' }}>{topic.description}</p>}

          {showStale && (
            <div className="stale-notice">
              <span>⏱ 快变领域：最新来源发布于 {topic.sourceNewest}（距今约 {Math.round(daysOld / 30)} 个月），工具版本与参数可能已变化</span>
              <button type="button" className="icon-btn" onClick={dismissStale} title="关闭提醒"><X size={14} /></button>
            </div>
          )}

          <div className="meta-row">
            <span>{topic.sourceCount} 来源</span>
            {topic.compiledAt && <><span>·</span><span>编译于 {topic.compiledAt}</span></>}
            {topic.lastChange && (
              <>
                <span>·</span>
                <button type="button" onClick={() => setShowChange(v => !v)} style={{ border: 'none', background: 'none', color: 'var(--accent)', cursor: 'pointer', padding: 0, font: 'inherit' }}>
                  查看本次变更 {showChange ? '▴' : '▾'}
                </button>
              </>
            )}
          </div>

          {showChange && topic.lastChange && (
            <div style={{ background: 'var(--surface-2)', border: '1px solid var(--rule)', borderRadius: 8, padding: '10px 14px', fontSize: 13, color: 'var(--ink-2)', marginBottom: 18 }}>
              {topic.lastChange}
            </div>
          )}

          <MarkdownRenderer markdown={topic.body || ''} refs={topic.refs} onPeekSource={onPeekSource} />

          <section id="wiki-refs" style={{ marginTop: 36, paddingTop: 20, borderTop: '1px solid var(--rule)' }}>
            <h2 style={{ fontSize: 16, margin: '0 0 10px' }}>参考来源</h2>
            <ul className="ref-list">
              {topic.refs.map(ref => (
                <li key={ref.id} className="ref-item">
                  <span className="ref-num">{ref.num}</span>
                  <span className={`type-dot ${ref.kind}`} />
                  <button
                    type="button"
                    onClick={() => onPeekSource(ref.id)}
                    style={{ border: 'none', background: 'none', color: 'var(--ink)', textAlign: 'left', cursor: 'pointer', padding: 0, font: 'inherit' }}
                  >
                    <strong>{ref.title}</strong>
                    <span style={{ color: 'var(--ink-3)', marginLeft: 8, fontSize: 12.5 }}>
                      {ref.author} · {ref.published}{ref.duration ? ` · ${ref.duration}` : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>

            {topic.unadoptedSources && topic.unadoptedSources.length > 0 && (
              <div style={{ marginTop: 14 }}>
                <button
                  type="button"
                  className="icon-btn bordered"
                  onClick={() => setShowUnadopted(v => !v)}
                >
                  另有 {topic.unadoptedSources.length} 篇重复印证来源未改动正文 {showUnadopted ? '▴' : '▾'}
                </button>
                {showUnadopted && (
                  <ul className="ref-list" style={{ marginTop: 8 }}>
                    {topic.unadoptedSources.map(u => (
                      <li key={u.id} className="ref-item">
                        <button type="button" onClick={() => onPeekSource(u.id)} style={{ border: 'none', background: 'none', color: 'var(--accent)', cursor: 'pointer', padding: 0 }}>
                          {u.id}
                        </button>
                        <span style={{ color: 'var(--ink-2)' }}>{u.reason}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>
        </article>

        <div className="reader-right" />
      </div>
    </div>
  )
}
