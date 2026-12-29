import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { FilePlus, Folder } from 'lucide-react'
import { api, kindLabel, wikiHref, type SourceSummary, type WikiTreeNode } from '../api'

interface HomePageProps {
  wikiTree: WikiTreeNode[]
  totalWikiPages: number
  onPeekSource: (id: string) => void
  onOpenNewPageModal: (defaultFolder?: string) => void
}

export function HomePage ({ wikiTree, totalWikiPages, onPeekSource, onOpenNewPageModal }: HomePageProps) {
  const [recent, setRecent] = useState<SourceSummary[]>([])
  const [totalSources, setTotalSources] = useState(0)
  const navigate = useNavigate()

  useEffect(() => {
    api.getSources({ limit: 8, sort: 'newest' }).then(r => {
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
          <div className="home-meta">{todayStr} · {totalWikiPages} 篇 Wiki 页面 · {totalSources} 张源卡片</div>
        </div>
        <button type="button" className="icon-btn bordered" onClick={() => onOpenNewPageModal('')}>
          <FilePlus size={14} /> 新建 Wiki 页面
        </button>
      </div>

      <div className="eyebrow" style={{ padding: '0 0 10px' }}>个人 Wiki 知识树</div>
      {wikiTree.length === 0 ? (
        <div className="empty-card" style={{ marginBottom: 24 }}>
          <p style={{ margin: '0 0 10px', color: 'var(--ink-2)', fontSize: 14 }}>
            还没有 Wiki 页面。你可以点击右上角新建，或在任意 AI 会话中往 <code>my-wiki/wiki/</code> 写入 Markdown 文件。
          </p>
        </div>
      ) : (
        <div className="topic-shelf">
          {wikiTree.map(node => {
            const dest = node.type === 'folder' ? (node.indexPath || node.children?.[0]?.path || node.path) : node.path
            return (
              <Link key={node.path} to={wikiHref(dest)} className="cover-card">
                <div>
                  <div className="cover-eyebrow" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {node.type === 'folder' && <Folder size={13} />}
                    <span>{node.title}</span>
                  </div>
                  <p className="cover-thesis">{node.description || (node.type === 'folder' ? `${node.children?.length || 0} 个子条目` : '点击展开阅读')}</p>
                </div>
                <div className="cover-foot">
                  <span>{node.type === 'folder' ? `${node.pageCount || 0} 篇页面` : `更新于 ${node.updatedAt || '—'}`}</span>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>{node.path}</span>
                </div>
              </Link>
            )
          })}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <span className="eyebrow" style={{ padding: 0 }}>最新源卡片</span>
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
                {(s.tags || []).slice(0, 3).map(tg => (
                  <button
                    key={tg}
                    type="button"
                    className="topic-chip clickable"
                    onClick={e => { e.stopPropagation(); navigate(`/library?tag=${encodeURIComponent(tg)}`) }}
                  >
                    #{tg}
                  </button>
                ))}
              </div>
            </div>
            {s.thumbnail && <img src={s.thumbnail} alt="" className="lib-thumb" loading="lazy" />}
          </div>
        ))}
      </div>
    </div>
  )
}
