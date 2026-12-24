import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Trash2 } from 'lucide-react'
import { api, kindLabel, type SourceKind, type SourceSummary, type TopicSummary } from '../api'

interface LibraryPageProps {
  topics: TopicSummary[]
  onPeekSource: (id: string) => void
  onRefreshTopics: () => void
}

type SortMode = 'newest' | 'oldest' | 'captured' | 'title'

export function LibraryPage ({ topics, onPeekSource, onRefreshTopics }: LibraryPageProps) {
  const [items, setItems] = useState<SourceSummary[]>([])
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [kind, setKind] = useState<string>('')
  const [topic, setTopic] = useState<string>('')
  const [status, setStatus] = useState<string>('')
  const [sort, setSort] = useState<SortMode>('newest')
  const [q, setQ] = useState<string>('')
  const [compact, setCompact] = useState(false)
  const [selectedIdx, setSelectedIdx] = useState(-1)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>('')
  const [deletingId, setDeletingId] = useState<string>('')
  const navigate = useNavigate()

  useEffect(() => {
    const t = setTimeout(() => {
      api.getSources({ kind, topic, status, sort, q, limit: 300 }).then(r => {
        setItems(r.items)
        setCounts(r.counts)
        setSelectedIdx(-1)
      }).catch(() => {})
    }, 80)
    return () => clearTimeout(t)
  }, [kind, topic, status, sort, q])

  useEffect(() => {
    if (!confirmDeleteId) return
    const timer = setTimeout(() => setConfirmDeleteId(''), 4000)
    return () => clearTimeout(timer)
  }, [confirmDeleteId])

  async function handleDeleteClick (e: React.MouseEvent, s: SourceSummary) {
    e.stopPropagation()
    if (confirmDeleteId !== s.id) {
      setConfirmDeleteId(s.id)
      return
    }
    setDeletingId(s.id)
    try {
      await api.deleteSource(s.id)
      setItems(prev => prev.filter(item => item.id !== s.id))
      setCounts(prev => ({
        ...prev,
        all: Math.max(0, (prev.all || 0) - 1),
        [s.kind]: Math.max(0, (prev[s.kind] || 0) - 1)
      }))
      setConfirmDeleteId('')
      onRefreshTopics()
    } catch (err) {
      console.error('Failed to delete source:', err)
    } finally {
      setDeletingId('')
    }
  }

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
          <select className="select-inline" value={sort} onChange={e => setSort(e.target.value as SortMode)} title="排序方式">
            <option value="newest">发布：由新到旧</option>
            <option value="oldest">发布：由旧到新</option>
            <option value="captured">收录：由新到旧</option>
            <option value="title">标题 A–Z</option>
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
          const isArmed = confirmDeleteId === s.id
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
              <div className="lib-row-actions">
                {!compact && s.thumbnail && <img src={s.thumbnail} alt="" className="lib-thumb" loading="lazy" />}
                <button
                  type="button"
                  className={`lib-delete-btn ${isArmed ? 'armed' : ''}`}
                  disabled={deletingId === s.id}
                  onClick={e => void handleDeleteClick(e, s)}
                  title={isArmed ? '再次点击确认永久删除此卡片' : '删除此卡片'}
                >
                  <Trash2 size={14} />
                  {isArmed && <span>{deletingId === s.id ? '删除中…' : '确认删除'}</span>}
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
