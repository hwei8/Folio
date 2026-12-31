import { useCallback, useEffect, useState } from 'react'
import { Link, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { ChevronDown, ChevronRight, FileText, Folder, Home, Inbox, Layers, Menu, Moon, PanelLeftClose, PanelLeftOpen, Plus, Search, Settings, Sun, X } from 'lucide-react'
import { api, wikiHref, type JobItem, type WikiTreeNode } from './api'
import { HomePage } from './pages/HomePage'
import { WikiPage } from './pages/WikiPage'
import { LibraryPage } from './pages/LibraryPage'
import { ReaderPage } from './pages/ReaderPage'
import { InboxPage } from './pages/InboxPage'
import { SettingsPage } from './pages/SettingsPage'
import { PeekDrawer } from './components/PeekDrawer'
import { CommandPalette } from './components/CommandPalette'

function collectFolderPaths (nodes: WikiTreeNode[]): string[] {
  const out: string[] = []
  for (const n of nodes) {
    if (n.type === 'folder') {
      out.push(n.path)
      if (n.children) out.push(...collectFolderPaths(n.children))
    }
  }
  return out
}

export default function App () {
  const navigate = useNavigate()
  const location = useLocation()
  const [wikiTree, setWikiTree] = useState<WikiTreeNode[]>([])
  const [totalWikiPages, setTotalWikiPages] = useState(0)
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({})
  const [jobs, setJobs] = useState<JobItem[]>([])
  const [totalSources, setTotalSources] = useState(0)
  const [peekSourceId, setPeekSourceId] = useState<string | null>(null)
  const [cmdkOpen, setCmdkOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [theme, setTheme] = useState<'paper' | 'dark'>(() => (localStorage.getItem('folio_theme') === 'dark' ? 'dark' : 'paper'))
  const [serifMode, setSerifMode] = useState<boolean>(() => localStorage.getItem('folio_serif') === '1')

  // Auto-close mobile drawer on route change
  useEffect(() => {
    setMobileNavOpen(false)
  }, [location.pathname, location.search])

  // New Wiki page modal state
  const [newPageOpen, setNewPageOpen] = useState(false)
  const [newPageFolder, setNewPageFolder] = useState('')
  const [newPageSlug, setNewPageSlug] = useState('')
  const [newPageTitle, setNewPageTitle] = useState('')
  const [newPageDesc, setNewPageDesc] = useState('')
  const [newPageTags, setNewPageTags] = useState('')

  const refreshTree = useCallback(() => {
    api.getWikiTree().then(r => {
      setWikiTree(r.tree)
      setTotalWikiPages(r.totalPages)
      setExpandedFolders(prev => {
        const next = { ...prev }
        // Default expand top-level folders on first load
        for (const node of r.tree) {
          if (node.type === 'folder' && next[node.path] === undefined) next[node.path] = true
        }
        return next
      })
    }).catch(() => {})
    api.getSources({ limit: 1 }).then(r => setTotalSources(r.total)).catch(() => {})
  }, [])

  const refreshJobs = useCallback(() => {
    api.getJobs().then(r => setJobs(r.jobs)).catch(() => {})
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'paper'
    localStorage.setItem('folio_theme', theme)
  }, [theme])

  useEffect(() => {
    refreshTree()
    refreshJobs()

    const es = new EventSource('/api/v1/events')
    es.addEventListener('job', () => { refreshJobs(); refreshTree() })
    es.addEventListener('wiki-updated', () => { refreshTree() })
    return () => es.close()
  }, [refreshTree, refreshJobs])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCmdkOpen(v => !v)
        return
      }
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.key === '[') setCollapsed(v => !v)
      else if (e.key === 'Escape') {
        setPeekSourceId(null)
        setCmdkOpen(false)
        setNewPageOpen(false)
        setMobileNavOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const activeJobsCount = jobs.filter(j => !['published', 'failed', 'needs_capture'].includes(j.captureStatus)).length
  const toggleTheme = () => setTheme(t => (t === 'dark' ? 'paper' : 'dark'))
  const toggleSerif = () => setSerifMode(s => { const next = !s; localStorage.setItem('folio_serif', next ? '1' : '0'); return next })

  const openNewPageModal = useCallback((defaultFolder = '', defaultSlug = '', defaultTitle = '') => {
    setNewPageFolder(defaultFolder)
    setNewPageSlug(defaultSlug)
    setNewPageTitle(defaultTitle)
    setNewPageDesc('')
    setNewPageTags('')
    setNewPageOpen(true)
  }, [])

  async function handleCreateWikiPage (e: React.FormEvent) {
    e.preventDefault()
    const cleanTitle = newPageTitle.trim()
    if (!cleanTitle) return
    const rawSlug = (newPageSlug.trim() || cleanTitle)
      .replace(/[\\:*?"<>|\s]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
    const cleanFolder = newPageFolder.trim().replace(/^\/+|\/+$/g, '')
    const fullPath = cleanFolder ? `${cleanFolder}/${rawSlug}` : rawSlug
    const tags = newPageTags.split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean)

    await api.saveWikiPage({
      path: fullPath,
      title: cleanTitle,
      description: newPageDesc.trim(),
      tags
    })
    setNewPageOpen(false)
    refreshTree()
    navigate(wikiHref(fullPath))
  }

  function renderTreeNodes (nodes: WikiTreeNode[], depth = 0) {
    return nodes.map(node => {
      if (node.type === 'folder') {
        const isOpen = !!expandedFolders[node.path]
        const dest = node.indexPath || node.children?.[0]?.path || ''
        return (
          <div key={`dir:${node.path}`}>
            <div className="tree-row" style={{ paddingLeft: 8 + depth * 12 }}>
              <button
                type="button"
                className="tree-toggle"
                onClick={() => setExpandedFolders(prev => ({ ...prev, [node.path]: !prev[node.path] }))}
                aria-label={isOpen ? '折叠目录' : '展开目录'}
              >
                {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </button>
              {dest ? (
                <NavLink
                  to={wikiHref(dest)}
                  className={({ isActive }) => `tree-link ${isActive ? 'active' : ''}`}
                  title={node.title}
                >
                  <Folder size={13} style={{ flexShrink: 0, color: 'var(--accent)' }} />
                  <span className="nav-label">{node.title}</span>
                </NavLink>
              ) : (
                <span className="tree-link" onClick={() => setExpandedFolders(prev => ({ ...prev, [node.path]: !prev[node.path] }))}>
                  <Folder size={13} style={{ flexShrink: 0 }} />
                  <span className="nav-label">{node.title}</span>
                </span>
              )}
              <span className="nav-count">{node.pageCount || 0}</span>
            </div>
            {isOpen && node.children && node.children.length > 0 && (
              <div>{renderTreeNodes(node.children, depth + 1)}</div>
            )}
          </div>
        )
      }

      return (
        <div key={`pg:${node.path}`} className="tree-row" style={{ paddingLeft: 24 + depth * 12 }}>
          <NavLink
            to={wikiHref(node.path)}
            className={({ isActive }) => `tree-link ${isActive ? 'active' : ''}`}
            title={node.title}
          >
            <FileText size={13} style={{ flexShrink: 0, opacity: 0.7 }} />
            <span className="nav-label">{node.title}</span>
          </NavLink>
        </div>
      )
    })
  }

  const allFolders = collectFolderPaths(wikiTree)

  return (
    <div className={`folio-shell ${collapsed ? 'collapsed' : ''}`}>
      {/* Mobile Sticky Top Navigation Bar (visible <= 900px) */}
      <header className="mobile-topbar">
        <button
          type="button"
          className="icon-btn bordered"
          onClick={() => setMobileNavOpen(true)}
          aria-label="打开目录侧栏"
        >
          <Menu size={18} />
          <span>目录</span>
        </button>
        <Link to="/" className="brand-link" style={{ fontSize: 17 }}>
          <span>◐</span>
          <span>Folio</span>
        </Link>
        <button
          type="button"
          className="icon-btn bordered"
          onClick={() => setCmdkOpen(true)}
          aria-label="搜索"
        >
          <Search size={16} />
        </button>
      </header>

      {mobileNavOpen && (
        <div className="mobile-nav-backdrop" onClick={() => setMobileNavOpen(false)} />
      )}

      <aside className={`folio-sidebar ${mobileNavOpen ? 'mobile-open' : ''}`}>
        <div style={{ minHeight: 0, overflowY: 'auto' }}>
          <div className="brand-bar">
            <Link to="/" className="brand-link">
              <span>◐</span>
              <span className="brand-name">Folio</span>
            </Link>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button type="button" className="kbd-chip" onClick={() => setCmdkOpen(true)}>⌘K</button>
              <button
                type="button"
                className="icon-btn mobile-close-btn"
                onClick={() => setMobileNavOpen(false)}
                aria-label="关闭侧栏"
              >
                <X size={16} />
              </button>
            </div>
          </div>

          <div className="nav-list">
            <NavLink to="/" end className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
              <span className="nav-link-left"><Home size={15} /><span className="nav-label">书房</span></span>
            </NavLink>
            <NavLink to="/library" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
              <span className="nav-link-left"><Layers size={15} /><span className="nav-label">卡片库</span></span>
              <span className="nav-count">{totalSources}</span>
            </NavLink>
            <NavLink to="/inbox" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
              <span className="nav-link-left"><Inbox size={15} /><span className="nav-label">采集队列</span></span>
              {activeJobsCount > 0 && <span className="live-pill">{activeJobsCount}</span>}
            </NavLink>
          </div>

          <div className="eyebrow" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>WIKI 目录树</span>
            <button
              type="button"
              className="tree-add-btn"
              onClick={() => openNewPageModal('')}
              title="新建 Wiki 页面"
            >
              <Plus size={13} />
            </button>
          </div>
          <div className="nav-list">
            {renderTreeNodes(wikiTree)}
          </div>
        </div>

        <div className="sidebar-footer">
          <button type="button" className="icon-btn" onClick={toggleTheme} title="切换 Paper 纸感亮色 / Graphite 精致暗色">
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            <span className="nav-label">{theme === 'dark' ? 'Paper' : 'Graphite'}</span>
          </button>
          <div className="sidebar-footer-right">
            <NavLink
              to="/settings"
              className={({ isActive }) => `icon-btn ${isActive ? 'active' : ''}`}
              title="设置"
              style={{ textDecoration: 'none' }}
            >
              <Settings size={15} />
            </NavLink>
            <button type="button" className="icon-btn" onClick={() => setCollapsed(v => !v)} title="折叠侧栏 [">
              {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
            </button>
          </div>
        </div>
      </aside>

      <main className="folio-main">
        <Routes>
          <Route
            path="/"
            element={
              <HomePage
                wikiTree={wikiTree}
                totalWikiPages={totalWikiPages}
                onPeekSource={setPeekSourceId}
                onOpenNewPageModal={openNewPageModal}
              />
            }
          />
          <Route
            path="/wiki/*"
            element={
              <WikiPage
                onPeekSource={setPeekSourceId}
                serifMode={serifMode}
                onToggleSerif={toggleSerif}
                onRefreshTree={refreshTree}
                onOpenNewPageModal={openNewPageModal}
              />
            }
          />
          <Route
            path="/library"
            element={<LibraryPage onPeekSource={setPeekSourceId} onRefreshCounts={refreshTree} />}
          />
          <Route
            path="/s/:id"
            element={<ReaderPage serifMode={serifMode} onToggleSerif={toggleSerif} />}
          />
          <Route path="/inbox" element={<InboxPage jobs={jobs} onRefreshJobs={refreshJobs} />} />
          <Route
            path="/settings"
            element={
              <SettingsPage
                theme={theme}
                onToggleTheme={toggleTheme}
                serifMode={serifMode}
                onToggleSerif={toggleSerif}
              />
            }
          />
        </Routes>
      </main>

      <PeekDrawer sourceId={peekSourceId} onClose={() => setPeekSourceId(null)} />
      <CommandPalette open={cmdkOpen} onClose={() => setCmdkOpen(false)} onToggleTheme={toggleTheme} />

      {newPageOpen && (
        <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget) setNewPageOpen(false) }}>
          <form className="cmdk-dialog" style={{ padding: 22, maxWidth: 480 }} onSubmit={handleCreateWikiPage}>
            <h3 style={{ fontFamily: 'var(--font-serif)', fontSize: 20, margin: '0 0 14px' }}>新建 Wiki 页面</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <label style={{ fontSize: 12, color: 'var(--ink-2)' }}>
                所在目录（留空为根目录，支持任意嵌套路径如 <code>ai-agents/tools</code>）
                <input
                  className="input-inline"
                  style={{ width: '100%', marginTop: 4 }}
                  list="folio-wiki-folders"
                  value={newPageFolder}
                  onChange={e => setNewPageFolder(e.target.value)}
                  placeholder="例如：ai-agents 或 ai-agents/tools"
                />
                <datalist id="folio-wiki-folders">
                  {allFolders.map(f => <option key={f} value={f} />)}
                </datalist>
              </label>
              <label style={{ fontSize: 12, color: 'var(--ink-2)' }}>
                页面标题
                <input
                  className="input-inline"
                  style={{ width: '100%', marginTop: 4 }}
                  required
                  value={newPageTitle}
                  onChange={e => setNewPageTitle(e.target.value)}
                  placeholder="例如：Claude Code 实战笔记"
                />
              </label>
              <label style={{ fontSize: 12, color: 'var(--ink-2)' }}>
                文件名（可选，写 <code>_index</code> 作为该目录的总览页）
                <input
                  className="input-inline"
                  style={{ width: '100%', marginTop: 4 }}
                  value={newPageSlug}
                  onChange={e => setNewPageSlug(e.target.value)}
                  placeholder="例如：claude-code 或 _index（留空则按标题生成）"
                />
              </label>
              <input
                className="input-inline"
                value={newPageDesc}
                onChange={e => setNewPageDesc(e.target.value)}
                placeholder="一句话简介（可选）"
              />
              <input
                className="input-inline"
                value={newPageTags}
                onChange={e => setNewPageTags(e.target.value)}
                placeholder="关联 Tag，空格或逗号分隔（可选，如 AI-Agent Claude-Code）"
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
                <button type="button" className="icon-btn bordered" onClick={() => setNewPageOpen(false)}>取消</button>
                <button type="submit" className="icon-btn primary">创建并打开</button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
