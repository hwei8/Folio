import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ChevronRight, Edit3, FilePlus, Folder, FileText, Save, Trash2, X, Link2 } from 'lucide-react'
import { api, wikiHref, type WikiPageDetail } from '../api'
import { extractHeadings, MarkdownRenderer } from '../components/MarkdownRenderer'

interface WikiPageProps {
  onPeekSource: (id: string) => void
  serifMode: boolean
  onToggleSerif: () => void
  onRefreshTree: () => void
  onOpenNewPageModal: (defaultFolder?: string, defaultSlug?: string, defaultTitle?: string) => void
}

export function WikiPage ({ onPeekSource, serifMode, onToggleSerif, onRefreshTree, onOpenNewPageModal }: WikiPageProps) {
  const params = useParams()
  const relPath = (params['*'] || '').replace(/^\/+|\/+$/g, '')
  const navigate = useNavigate()

  const [page, setPage] = useState<WikiPageDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(false)
  const [draftRaw, setDraftRaw] = useState('')
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => {
    setEditing(false)
    setConfirmDelete(false)
    if (!relPath) {
      setLoading(false)
      setPage(null)
      return
    }
    setLoading(true)
    api.getWikiPage(relPath)
      .then(r => {
        setPage(r.page)
        setDraftRaw(r.page.raw || '')
      })
      .catch(() => setPage(null))
      .finally(() => setLoading(false))
  }, [relPath])

  useEffect(() => {
    if (!confirmDelete) return
    const t = setTimeout(() => setConfirmDelete(false), 4000)
    return () => clearTimeout(t)
  }, [confirmDelete])

  async function handleSaveEdit () {
    if (!page) return
    setSaving(true)
    try {
      await api.saveWikiPage({ path: page.path, rawMarkdown: draftRaw })
      const refreshed = await api.getWikiPage(page.path)
      setPage(refreshed.page)
      setDraftRaw(refreshed.page.raw || '')
      setEditing(false)
      onRefreshTree()
    } catch (err) {
      alert(String(err))
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete () {
    if (!page) return
    if (!confirmDelete) {
      setConfirmDelete(true)
      return
    }
    await api.deleteWikiPage(page.path)
    onRefreshTree()
    navigate('/')
  }

  if (loading) return <div className="page-container" style={{ color: 'var(--ink-3)' }}>加载 Wiki 页面…</div>

  if (!page) {
    return (
      <div className="page-container">
        <div className="empty-card">
          <h2 style={{ fontFamily: 'var(--font-serif)', margin: '0 0 8px' }}>未找到页面：{relPath || '（空路径）'}</h2>
          <p style={{ color: 'var(--ink-2)', fontSize: 14, margin: '0 0 16px' }}>
            你可以立即在这里创建这个 Markdown 页面，或在任意外部会话中直接写入 <code>my-wiki/wiki/{relPath || 'topic'}.md</code>。
          </p>
          <button
            type="button"
            className="icon-btn primary"
            onClick={() => onOpenNewPageModal(relPath.includes('/') ? relPath.split('/').slice(0, -1).join('/') : '', relPath.split('/').pop() || '', '')}
          >
            <FilePlus size={14} /> 创建此页面
          </button>
        </div>
      </div>
    )
  }

  const headings = extractHeadings(page.body || '')
  const targetFolderForChild = page.folder || (page.isIndex ? page.path.replace(/\/_index$/i, '') : '')

  return (
    <div className="page-container">
      <div className="reader-topbar">
        {/* Breadcrumbs */}
        <nav className="breadcrumbs" aria-label="路径导航">
          {page.breadcrumbs.map((bc, i) => {
            const isLast = i === page.breadcrumbs.length - 1
            return (
              <span key={`${bc.path}-${i}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                {i > 0 && <ChevronRight size={12} style={{ color: 'var(--ink-3)' }} />}
                {isLast || !bc.path
                  ? <span style={{ color: isLast ? 'var(--ink)' : 'var(--ink-3)', fontWeight: isLast ? 500 : 400 }}>{bc.title}</span>
                  : <Link to={wikiHref(bc.path)} style={{ color: 'var(--ink-2)', textDecoration: 'none' }}>{bc.title}</Link>}
              </span>
            )
          })}
          <span style={{ color: 'var(--ink-3)', marginLeft: 8, fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>
            wiki/{page.path}.md
          </span>
        </nav>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" className="icon-btn bordered" onClick={onToggleSerif}>
            Aa {serifMode ? '宋体' : '默认'}
          </button>
          <button
            type="button"
            className="icon-btn bordered"
            onClick={() => onOpenNewPageModal(targetFolderForChild)}
            title="在当前目录下新建子页面"
          >
            <FilePlus size={13} /> 新建子页
          </button>
          {editing ? (
            <>
              <button type="button" className="icon-btn primary" onClick={() => void handleSaveEdit()} disabled={saving}>
                <Save size={13} /> {saving ? '保存中…' : '保存'}
              </button>
              <button type="button" className="icon-btn bordered" onClick={() => { setEditing(false); setDraftRaw(page.raw || '') }}>
                <X size={13} /> 取消
              </button>
            </>
          ) : (
            <button type="button" className="icon-btn bordered" onClick={() => setEditing(true)}>
              <Edit3 size={13} /> 编辑
            </button>
          )}
          <button
            type="button"
            className={`icon-btn bordered ${confirmDelete ? 'danger-solid' : ''}`}
            onClick={() => void handleDelete()}
            title={confirmDelete ? '再次点击确认删除此页面' : '删除页面'}
          >
            <Trash2 size={13} /> {confirmDelete ? '确认删除' : ''}
          </button>
        </div>
      </div>

      <div className="reader-grid">
        <nav className="reader-toc" aria-label="章节目录">
          <div className="eyebrow" style={{ padding: '0 8px 6px' }}>目录</div>
          {headings.filter(h => h.text !== '参考来源').map(h => (
            <a key={h.id} href={`#${h.id}`} className="toc-item" style={{ paddingLeft: h.level === 3 ? 16 : 8 }}>
              {h.text}
            </a>
          ))}
          {page.children.length > 0 && <a href="#wiki-children" className="toc-item">子页面 ({page.children.length})</a>}
          {page.refs.length > 0 && <a href="#wiki-refs" className="toc-item">引用卡片 ({page.refs.length})</a>}
          {page.backlinks.length > 0 && <a href="#wiki-backlinks" className="toc-item">反向链接 ({page.backlinks.length})</a>}
        </nav>

        <article className={`reader-column ${serifMode ? 'serif-mode' : ''}`}>
          {editing ? (
            <div>
              <div className="eyebrow" style={{ marginBottom: 8 }}>直接编辑 Markdown（保存后自动提交并刷新双链/搜索）</div>
              <textarea
                className="wiki-editor-textarea"
                value={draftRaw}
                onChange={e => setDraftRaw(e.target.value)}
                rows={28}
                spellCheck={false}
              />
            </div>
          ) : (
            <>
              <h1 className="display-title">{page.title}</h1>
              {page.description && <p style={{ color: 'var(--ink-2)', fontSize: 15, margin: '0 0 12px' }}>{page.description}</p>}

              <div className="meta-row" style={{ marginBottom: 18 }}>
                <span>更新于 {page.updatedAt}</span>
                {page.backlinks.length > 0 && <><span>·</span><span>{page.backlinks.length} 条反向链接</span></>}
                {page.refs.length > 0 && <><span>·</span><span>引用 {page.refs.length} 张卡片</span></>}
                {page.tags.map(tg => (
                  <Link key={tg} to={`/library?tag=${encodeURIComponent(tg)}`} className="topic-chip" style={{ textDecoration: 'none' }}>
                    #{tg}
                  </Link>
                ))}
              </div>

              <MarkdownRenderer
                markdown={page.body || ''}
                refs={page.refs}
                outboundLinks={page.outboundLinks}
                onPeekSource={onPeekSource}
                onCreateMissingWiki={(target, title) => {
                  const parts = target.split('/')
                  const dir = parts.length > 1 ? parts.slice(0, -1).join('/') : targetFolderForChild
                  const slug = parts[parts.length - 1]
                  onOpenNewPageModal(dir, slug, title)
                }}
              />

              {/* Child pages / subfolders inside this domain */}
              {page.children.length > 0 && (
                <section id="wiki-children" style={{ marginTop: 32, paddingTop: 20, borderTop: '1px solid var(--rule)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                    <h2 style={{ fontSize: 16, margin: 0 }}>下级页面与子目录</h2>
                    <button type="button" className="icon-btn bordered" onClick={() => onOpenNewPageModal(targetFolderForChild)}>
                      <FilePlus size={13} /> 新增子页
                    </button>
                  </div>
                  <div className="child-cards-grid">
                    {page.children.map(ch => (
                      <Link key={ch.path} to={wikiHref(ch.path)} className="child-card">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 14.5, color: 'var(--ink)' }}>
                          {ch.type === 'folder' ? <Folder size={14} style={{ color: 'var(--accent)' }} /> : <FileText size={14} style={{ color: 'var(--ink-3)' }} />}
                          <span>{ch.title}</span>
                          {ch.type === 'folder' && ch.pageCount != null && (
                            <span className="nav-count" style={{ marginLeft: 'auto' }}>{ch.pageCount} 页</span>
                          )}
                        </div>
                        {ch.excerpt && <p className="child-card-excerpt">{ch.excerpt}</p>}
                      </Link>
                    ))}
                  </div>
                </section>
              )}

              {/* Referenced Source Cards */}
              {page.refs.length > 0 && (
                <section id="wiki-refs" style={{ marginTop: 32, paddingTop: 20, borderTop: '1px solid var(--rule)' }}>
                  <h2 style={{ fontSize: 16, margin: '0 0 10px' }}>引用的源卡片</h2>
                  <ul className="ref-list">
                    {page.refs.map(ref => (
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
                </section>
              )}

              {/* Automatic Backlinks */}
              <section id="wiki-backlinks" style={{ marginTop: 32, paddingTop: 20, borderTop: '1px solid var(--rule)' }}>
                <h2 style={{ fontSize: 15, margin: '0 0 10px', display: 'flex', alignItems: 'center', gap: 6, color: 'var(--ink-2)' }}>
                  <Link2 size={15} /> 反向链接（Backlinks · {page.backlinks.length}）
                </h2>
                {page.backlinks.length === 0 ? (
                  <p style={{ fontSize: 13, color: 'var(--ink-3)', margin: 0 }}>
                    暂无其他 Wiki 页面链接到本页。在任意页面写 <code>[[{page.path}]]</code> 或 <code>[[{page.title}]]</code> 即可自动建立双向关联。
                  </p>
                ) : (
                  <div className="backlinks-list">
                    {page.backlinks.map(bl => (
                      <Link key={bl.fromPath} to={wikiHref(bl.fromPath)} className="backlink-item">
                        <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--ink)' }}>{bl.fromTitle}</div>
                        <div style={{ fontSize: 12.5, color: 'var(--ink-2)', marginTop: 3 }}>{bl.snippet}</div>
                      </Link>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
        </article>

        <div className="reader-right" />
      </div>
    </div>
  )
}
