import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Tag, Trash2, X } from 'lucide-react'
import { api, kindLabel, type SourceKind, type SourceSummary, type TagCount } from '../api'

interface LibraryPageProps {
  onPeekSource: (id: string) => void
  onRefreshCounts: () => void
}

type SortMode = 'newest' | 'oldest' | 'captured' | 'title'

export function LibraryPage ({ onPeekSource, onRefreshCounts }: LibraryPageProps) {
  const [searchParams, setSearchParams] = useSearchParams()
  const [items, setItems] = useState<SourceSummary[]>([])
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [allTags, setAllTags] = useState<TagCount[]>([])
  const [kind, setKind] = useState<string>('')
  const [tag, setTag] = useState<string>(() => searchParams.get('tag') || '')
  const [sort, setSort] = useState<SortMode>('newest')
  const [q, setQ] = useState<string>('')
  const [compact, setCompact] = useState(false)
  const [selectedIdx, setSelectedIdx] = useState(-1)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>('')
  const [deletingId, setDeletingId] = useState<string>('')
  const navigate = useNavigate()

  useEffect(() => {
    const paramTag = searchParams.get('tag') || ''
    if (paramTag !== tag) setTag(paramTag)
  }, [searchParams])

  function selectTag (nextTag: string) {
    setTag(nextTag)
    const next = new URLSearchParams(searchParams)
    if (nextTag) next.set('tag', nextTag)
    else next.delete('tag')
    setSearchParams(next, { replace: true })
  }

  useEffect(() => {
    const t = setTimeout(() => {
      api.getSources({ kind, tag, sort, q, limit: 300 }).then(r => {
        setItems(r.items)
        setCounts(r.counts)
        setAllTags(r.tags || [])
        setSelectedIdx(-1)
      }).catch(() => {})
    }, 80)
    return () => clearTimeout(t)
  }, [kind, tag, sort, q])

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
      onRefreshCounts()
    } catch (err) {
      console.error('Failed to delete source:', err)
    } finally {
      setDeletingId('')
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const elTag = (e.target as HTMLElement)?.tagName
      if (elTag === 'INPUT' || elTag === 'TEXTAREA' || elTag === 'SELECT') return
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

  const hotTags = allTags.slice(0, 14)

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
          <select className="select-inline" value={tag} onChange={e => selectTag(e.target.value)} title="按 Tag 筛选">
            <option value="">全部 Tag（{allTags.length}）</option>
            {allTags.map(t => (
              <option key={t.name} value={t.name}>#{t.name} ({t.count})</option>
            ))}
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
            placeholder="过滤标题、作者、Tag、摘要…"
          />
          <button type="button" className="icon-btn bordered" onClick={() => setCompact(v => !v)}>
            {compact ? '舒适视图' : '紧凑视图'}
          </button>
        </div>
      </div>

      {/* Popular Tags Quick Bar */}
      {hotTags.length > 0 && (
        <div className="tag-strip">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: 'var(--ink-3)', marginRight: 2 }}>
            <Tag size={12} /> 热门 Tag:
          </span>
          {tag && !hotTags.some(h => h.name === tag) && (
            <button type="button" className="tag-pill active" onClick={() => selectTag('')}>
              #{tag} <X size={11} />
            </button>
          )}
          {hotTags.map(ht => {
            const active = tag.toLowerCase() === ht.name.toLowerCase()
            return (
              <button
                key={ht.name}
                type="button"
                className={`tag-pill ${active ? 'active' : ''}`}
                onClick={() => selectTag(active ? '' : ht.name)}
              >
                #{ht.name} <span className="tag-pill-count">{ht.count}</span>
              </button>
            )
          })}
          {tag && (
            <button type="button" className="tag-pill" onClick={() => selectTag('')} style={{ color: 'var(--ink-3)' }}>
              清除筛选
            </button>
          )}
        </div>
      )}

      <div style={{ fontSize: 12, color: 'var(--ink-3)', marginBottom: 8 }}>
        共 {items.length} 条{tag ? `（Tag: #${tag}）` : ''} · 键盘 <kbd>j</kbd>/<kbd>k</kbd> 移动，<kbd>Space</kbd> 侧边预览，<kbd>Enter</kbd> 打开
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
                <div
                  className="lib-title"
                  title={s.originalTitle && s.originalTitle !== s.title ? `原标题：${s.originalTitle}` : undefined}
                >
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
                  {(s.tags || []).slice(0, 4).map(tg => (
                    <button
                      key={tg}
                      type="button"
                      className={`topic-chip clickable ${tag.toLowerCase() === tg.toLowerCase() ? 'active' : ''}`}
                      onClick={e => {
                        e.stopPropagation()
                        selectTag(tag.toLowerCase() === tg.toLowerCase() ? '' : tg)
                      }}
                    >
                      #{tg}
                    </button>
                  ))}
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
