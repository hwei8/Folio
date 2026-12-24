import { useCallback, useEffect, useState } from 'react'
import { Link, NavLink, Route, Routes } from 'react-router-dom'
import { BookOpen, Home, Inbox, Layers, Moon, PanelLeftClose, PanelLeftOpen, Plus, Sun } from 'lucide-react'
import { api, type JobItem, type TopicSummary } from './api'
import { HomePage } from './pages/HomePage'
import { WikiPage } from './pages/WikiPage'
import { LibraryPage } from './pages/LibraryPage'
import { ReaderPage } from './pages/ReaderPage'
import { InboxPage } from './pages/InboxPage'
import { PeekDrawer } from './components/PeekDrawer'
import { CommandPalette } from './components/CommandPalette'

export default function App () {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('folio_theme')
    if (saved === 'light' || saved === 'dark') return saved
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  })
  const [serifMode, setSerifMode] = useState(() => localStorage.getItem('folio_serif') === '1')
  const [collapsed, setCollapsed] = useState(false)
  const [topics, setTopics] = useState<TopicSummary[]>([])
  const [totalSources, setTotalSources] = useState(0)
  const [jobs, setJobs] = useState<JobItem[]>([])
  const [peekSourceId, setPeekSourceId] = useState<string | null>(null)
  const [cmdkOpen, setCmdkOpen] = useState(false)
  const [newTopicOpen, setNewTopicOpen] = useState(false)
  const [newTopicTitle, setNewTopicTitle] = useState('')
  const [newTopicDesc, setNewTopicDesc] = useState('')
  const [newTopicVol, setNewTopicVol] = useState<'fast' | 'evergreen'>('fast')

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    localStorage.setItem('folio_theme', theme)
  }, [theme])

  const refreshTopics = useCallback(() => {
    api.getTopics().then(r => setTopics(r.topics)).catch(() => {})
    api.getSources({ limit: 1 }).then(r => setTotalSources(r.total)).catch(() => {})
  }, [])

  const refreshJobs = useCallback(() => {
    api.getJobs().then(r => setJobs(r.jobs)).catch(() => {})
  }, [])

  useEffect(() => {
    refreshTopics()
    refreshJobs()
    const es = new EventSource('/api/v1/events')
    es.addEventListener('job', () => refreshJobs())
    es.addEventListener('wiki-updated', () => refreshTopics())
    return () => es.close()
  }, [refreshTopics, refreshJobs])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCmdkOpen(v => !v)
      } else if (e.key === '[' && (e.target as HTMLElement)?.tagName !== 'INPUT' && (e.target as HTMLElement)?.tagName !== 'TEXTAREA') {
        setCollapsed(v => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const activeJobsCount = jobs.filter(j => !['published', 'failed', 'needs_capture'].includes(j.captureStatus)).length

  function toggleTheme () {
    setTheme(t => t === 'dark' ? 'light' : 'dark')
  }

  function toggleSerif () {
    setSerifMode(v => {
      const next = !v
      localStorage.setItem('folio_serif', next ? '1' : '0')
      return next
    })
  }

  async function handleCreateTopic (e: React.FormEvent) {
    e.preventDefault()
    if (!newTopicTitle.trim()) return
    await api.createTopic({ title: newTopicTitle.trim(), description: newTopicDesc.trim(), volatility: newTopicVol })
    setNewTopicTitle('')
    setNewTopicDesc('')
    setNewTopicOpen(false)
    refreshTopics()
  }

  return (
    <div className={`folio-shell ${collapsed ? 'collapsed' : ''}`}>
      <aside className="folio-sidebar">
        <div>
          <div className="brand-bar">
            <Link to="/" className="brand-link">
              <span>◐</span>
              <span className="brand-name">Folio</span>
            </Link>
            <button type="button" className="kbd-chip" onClick={() => setCmdkOpen(true)}>⌘K</button>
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

          <div className="eyebrow">专题手册</div>
          <div className="nav-list">
            {topics.map(t => (
              <NavLink
                key={t.slug}
                to={`/wiki/${encodeURIComponent(t.slug)}`}
                className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                title={t.title}
              >
                <span className="nav-link-left"><BookOpen size={14} /><span className="nav-label">{t.title}</span></span>
                <span className="nav-count">{t.sourceCount}</span>
              </NavLink>
            ))}
            <button type="button" className="nav-link" onClick={() => setNewTopicOpen(true)}>
              <span className="nav-link-left"><Plus size={14} /><span className="nav-label">新建专题</span></span>
            </button>
          </div>
        </div>

        <div className="sidebar-footer">
          <button type="button" className="icon-btn" onClick={toggleTheme} title="切换 Paper 纸感亮色 / Graphite 精致暗色">
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            <span className="nav-label">{theme === 'dark' ? 'Paper' : 'Graphite'}</span>
          </button>
          <button type="button" className="icon-btn" onClick={() => setCollapsed(v => !v)} title="折叠侧栏 [">
            {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </button>
        </div>
      </aside>

      <main className="folio-main">
        <Routes>
          <Route path="/" element={<HomePage topics={topics} onPeekSource={setPeekSourceId} />} />
          <Route
            path="/wiki/:slug"
            element={<WikiPage onPeekSource={setPeekSourceId} serifMode={serifMode} onToggleSerif={toggleSerif} onRefreshTopics={refreshTopics} />}
          />
          <Route path="/library" element={<LibraryPage topics={topics} onPeekSource={setPeekSourceId} onRefreshTopics={refreshTopics} />} />
          <Route
            path="/s/:id"
            element={<ReaderPage topics={topics} serifMode={serifMode} onToggleSerif={toggleSerif} onRefreshTopics={refreshTopics} />}
          />
          <Route path="/inbox" element={<InboxPage topics={topics} jobs={jobs} onRefreshJobs={refreshJobs} />} />
        </Routes>
      </main>

      <PeekDrawer sourceId={peekSourceId} onClose={() => setPeekSourceId(null)} />
      <CommandPalette open={cmdkOpen} onClose={() => setCmdkOpen(false)} onToggleTheme={toggleTheme} />

      {newTopicOpen && (
        <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget) setNewTopicOpen(false) }}>
          <form className="cmdk-dialog" style={{ padding: 22, maxWidth: 460 }} onSubmit={handleCreateTopic}>
            <h3 style={{ fontFamily: 'var(--font-serif)', fontSize: 20, margin: '0 0 14px' }}>新建固定专题</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <input className="input-inline" required value={newTopicTitle} onChange={e => setNewTopicTitle(e.target.value)} placeholder="专题名称（如：分布式系统工程）" />
              <input className="input-inline" value={newTopicDesc} onChange={e => setNewTopicDesc(e.target.value)} placeholder="一句话定位：收什么、不收什么" />
              <select className="select-inline" value={newTopicVol} onChange={e => setNewTopicVol(e.target.value as 'fast' | 'evergreen')}>
                <option value="fast">⚡ 快变领域（超 6 个月温和提醒时效）</option>
                <option value="evergreen">🌲 常青原理（不标过期提醒）</option>
              </select>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
                <button type="button" className="icon-btn bordered" onClick={() => setNewTopicOpen(false)}>取消</button>
                <button type="submit" className="icon-btn primary">创建专题</button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
