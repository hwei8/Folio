import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, kindLabel, type SourceKind, type SourceSummary, type TopicSummary } from '../api'

interface LibraryPageProps {
  topics: TopicSummary[]
  onPeekSource: (id: string) => void
}

export function LibraryPage ({ topics, onPeekSource }: LibraryPageProps) {
  const [items, setItems] = useState<SourceSummary[]>([])
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [kind, setKind] = useState<string>('')
  const [topic, setTopic] = useState<string>('')
  const [status, setStatus] = useState<string>('')
  const [q, setQ] = useState<string>('')
  const [compact, setCompact] = useState(false)
  const [selectedIdx, setSelectedIdx] = useState(-1)
  const navigate = useNavigate()

  useEffect(() => {
    const t = setTimeout(() => {
      api.getSources({ kind, topic, status, q, limit: 300 }).then(r => {
        setItems(r.items)
        setCounts(r.counts)
        setSelectedIdx(-1)
      }).catch(() => {})
    }, 80)
    return () => clearTimeout(t)
  }, [kind, topic, status, q])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.key === 'j') {
        e.preventDefault()
        setSelectedIdx(i => Math.min(items.length - 1, i + 1))
      } else if (e.key === 'k') {
        e.preventDefault()
        setSelectedIdx(i => Math.max(0, i - 1))
      } else if (e.key === 'Enter' && selectedIdx >= 0 && items[selectedIdx]) {
        navigate(`/s/${encodeURIComponent(items[selectedIdx].id)}`)
      } else if (e.key === ' ' && selectedIdx >= 0 && items[selectedIdx]) {
        e.preventDefault()
        onPeekSource(items[selectedIdx].id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [items, selectedIdx, navigate, onPeekSource])

  const tabs: { key: string; label: string; count?: number }[] = [
    { key: '', label: '全部', count: counts.all },
    { key: 'video', label: '视频', count: counts.video },
    { key: 'discussion', label: 'Reddit', count: counts.discussion },
    { key: 'thread', label: '推文串', count: counts.thread },
    { key: 'article', label: '长文', count: counts.article }
  ]

  function dimensionText (s: SourceSummary) {
    if (s.kind === 'video') return s.duration || ''
    if (s.kind === 'discussion') return `${s.commentCount || 0} 评论 · ▲${s.score || 0}`
    if (s.kind === 'thread') return `${s.tweetCount || 0} 条`
    if (s.readMinutes) return `${s.readMinutes} 分钟`
    return ''
  }

  return (
    <div className="page-container">
      <div className="filter-bar">
        <div className="seg-control">
          {tabs.map(tb => (
            <button
              key={tb.key}
              type="button"
              className={`seg-btn ${kind === tb.key ? 'active' : ''}`}
              onClick={() => setKind(tb.key)}
            >
              {tb.label}{tb.count !== undefined ? ` ${tb.count}` : ''}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <select className="select-inline" value={topic} onChange={e => setTopic(e.target.value)}>
            <option value="">全部专题</option>
            {topics.map(t => <option key={t.slug} value={t.slug}>{t.title}</option>)}
          </select>
          <select className="select-inline" value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">全部状态</option>
            <option value="unclassified">仅存卡片（未归类）</option>
            <option value="partial">数据残缺 partial</option>
          </select>
          <input
            className="input-inline"
            type="search"
            value={q}
            onChange={e => setQ(e.target.value)}
            placeholder="过滤标题、作者、摘要…"
          />
          <button type="button" className="icon-btn bordered" onClick={() => setCompact(v => !v)}>
            {compact ? '舒适视图' : '紧凑视图'}
          </button>
        </div>
      </div>

      <div style={{ fontSize: 12, color: 'var(--ink-3)', marginBottom: 8 }}>
        共 {items.length} 条 · 键盘 <kbd>j</kbd>/<kbd>k</kbd> 移动，<kbd>Space</kbd> 侧边预览，<kbd>Enter</kbd> 打开
      </div>

      <div>
        {items.map((s, idx) => {
          const dim = dimensionText(s)
          return (
            <div
              key={s.id}
              className={`lib-row ${compact ? 'compact' : ''} ${idx === selectedIdx ? 'selected' : ''}`}
              onClick={() => navigate(`/s/${encodeURIComponent(s.id)}`)}
            >
              <div className="lib-row-body">
                <div className="lib-title">
                  <span className={`type-dot ${s.kind as SourceKind}`} />
                  <span>{s.title}</span>
                  {s.quality !== 'complete' && (
                    <span style={{ fontSize: 11, color: 'var(--warn)', fontWeight: 500 }}>⚠ {s.quality}</span>
                  )}
                </div>
                {!compact && s.tldr && <div className="lib-tldr">{s.tldr}</div>}
                <div className="lib-meta">
                  <span>{s.author}</span>
                  <span>·</span>
                  <span>{kindLabel(s.kind)}</span>
                  {dim && <><span>·</span><span>{dim}</span></>}
                  <span>·</span>
                  <span>{s.published}</span>
                  {s.topics.length > 0
                    ? s.topics.slice(0, 2).map(tp => <span key={tp} className="topic-chip">{tp}</span>)
                    : <span style={{ color: 'var(--ink-3)' }}>未归类</span>}
                </div>
              </div>
              {!compact && s.thumbnail && <img src={s.thumbnail} alt="" className="lib-thumb" loading="lazy" />}
            </div>
          )
        })}
      </div>
    </div>
  )
}
