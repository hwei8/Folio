import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, kindLabel, type SourceSummary, type TopicSummary } from '../api'

interface HomePageProps {
  topics: TopicSummary[]
  onPeekSource: (id: string) => void
}

function monthsOld (dateStr: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return 0
  return Math.round((Date.now() - new Date(`${dateStr}T00:00:00Z`).getTime()) / (86400000 * 30))
}

export function HomePage ({ topics, onPeekSource }: HomePageProps) {
  const [recent, setRecent] = useState<SourceSummary[]>([])
  const [totalSources, setTotalSources] = useState(0)
  const navigate = useNavigate()

  useEffect(() => {
    api.getSources({ limit: 8 }).then(r => {
      setRecent(r.items)
      setTotalSources(r.total)
    }).catch(() => {})
  }, [])

  const todayStr = new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })

  return (
    <div className="page-container">
      <div className="home-header">
        <div>
          <div className="eyebrow" style={{ padding: '0 0 4px' }}>书房 · Folio</div>
          <div className="home-meta">{todayStr} · {topics.length} 篇固定专题 · {totalSources} 张源卡片</div>
        </div>
      </div>

      <div className="eyebrow" style={{ padding: '0 0 10px' }}>专题手册</div>
      <div className="topic-shelf">
        {topics.map(t => {
          const mOld = t.volatility === 'fast' ? monthsOld(t.sourceNewest) : 0
          return (
            <Link key={t.slug} to={`/wiki/${encodeURIComponent(t.slug)}`} className="cover-card">
              <div>
                <div className="cover-eyebrow">{t.title}</div>
                <p className="cover-thesis">{t.thesisLead || t.description}</p>
              </div>
              <div className="cover-foot">
                <span>{t.sourceCount} 来源 · 截至 {t.sourceNewest ? t.sourceNewest.slice(0, 7) : '—'}</span>
                {t.volatility === 'fast' && mOld >= 6
                  ? <span className="status-warn">⏱ 快变 · {mOld} 个月未更新</span>
                  : t.volatility === 'evergreen'
                    ? <span className="status-ok">🌲 常青原理</span>
                    : null}
              </div>
            </Link>
          )
        })}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <span className="eyebrow" style={{ padding: 0 }}>最近进入卡片库</span>
        <Link to="/library" className="icon-btn bordered" style={{ textDecoration: 'none' }}>全部 {totalSources} 张 →</Link>
      </div>

      <div>
        {recent.map(s => (
          <div
            key={s.id}
            className="lib-row"
            onClick={() => navigate(`/s/${encodeURIComponent(s.id)}`)}
            onContextMenu={e => { e.preventDefault(); onPeekSource(s.id) }}
          >
            <div className="lib-row-body">
              <div className="lib-title">
                <span className={`type-dot ${s.kind}`} />
                <span>{s.title}</span>
              </div>
              {s.tldr && <div className="lib-tldr">{s.tldr}</div>}
              <div className="lib-meta">
                <span>{s.author}</span>
                <span>·</span>
                <span>{kindLabel(s.kind)}</span>
                {s.duration && <><span>·</span><span>{s.duration}</span></>}
                {s.commentCount > 0 && <><span>·</span><span>{s.commentCount} 评论</span></>}
                <span>·</span>
                <span>{s.published}</span>
                {s.topics.length > 0
                  ? s.topics.slice(0, 2).map(tp => <span key={tp} className="topic-chip">{tp}</span>)
                  : <span style={{ color: 'var(--ink-3)' }}>仅存卡片</span>}
              </div>
            </div>
            {s.thumbnail && <img src={s.thumbnail} alt="" className="lib-thumb" loading="lazy" />}
          </div>
        ))}
      </div>
    </div>
  )
}
