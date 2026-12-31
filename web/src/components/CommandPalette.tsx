import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, formatTime, wikiHref, type SearchResponse } from '../api'

interface CommandPaletteProps {
  open: boolean
  onClose: () => void
  onToggleTheme: () => void
}

export function CommandPalette ({ open, onClose, onToggleTheme }: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const [res, setRes] = useState<SearchResponse | null>(null)
  const [capturing, setCapturing] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()

  const isUrl = /^https?:\/\/\S+$/i.test(query.trim())

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 20)
    } else {
      setQuery('')
      setRes(null)
    }
  }, [open])

  useEffect(() => {
    if (!open || !query.trim() || isUrl) {
      setRes(null)
      return
    }
    let cleanQ = query.trim()
    let kind = ''
    if (cleanQ.startsWith('/v ')) { kind = 'video'; cleanQ = cleanQ.slice(3) }
    else if (cleanQ.startsWith('/r ')) { kind = 'discussion'; cleanQ = cleanQ.slice(3) }
    else if (cleanQ.startsWith('/x ')) { kind = 'thread'; cleanQ = cleanQ.slice(3) }
    else if (cleanQ.startsWith('/a ')) { kind = 'article'; cleanQ = cleanQ.slice(3) }

    const t = setTimeout(() => {
      api.search(cleanQ, kind).then(setRes).catch(() => {})
    }, 90)
    return () => clearTimeout(t)
  }, [query, open, isUrl])

  if (!open) return null

  async function handleCaptureUrl () {
    setCapturing(true)
    try {
      const r = await api.submitCapture({ url: query.trim() })
      onClose()
      if (r.alreadyExists) navigate(`/s/${encodeURIComponent(r.sourceId)}`)
      else navigate('/inbox')
    } catch (err) {
      alert(String(err))
    } finally {
      setCapturing(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="cmdk-dialog" role="dialog" aria-label="全局命令搜索">
        <input
          ref={inputRef}
          className="cmdk-input"
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Escape') onClose()
            if (e.key === 'Enter' && isUrl) void handleCaptureUrl()
          }}
          placeholder="搜索专题、卡片、正文原句（/v /r /x /a 过滤），或直接粘贴链接采集…"
        />

        <div className="cmdk-results">
          {isUrl && (
            <div className="cmdk-row" onClick={() => void handleCaptureUrl()}>
              <span>⇣ {capturing ? '提交采集中…' : `采集此链接：${query.trim()}`}</span>
              <span className="nav-count">↵</span>
            </div>
          )}

          {res && res.topics.length > 0 && (
            <>
              <div className="eyebrow" style={{ padding: '6px 18px 4px' }}>Wiki 页面</div>
              {res.topics.map(t => (
                <div key={t.slug} className="cmdk-row" onClick={() => { onClose(); navigate(wikiHref(t.slug)) }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <strong>{t.title}</strong> {t.snippet && <span style={{ color: 'var(--ink-3)' }}>· {t.snippet}</span>}
                  </span>
                  <span className="nav-count">Wiki</span>
                </div>
              ))}
            </>
          )}

          {res && res.hits.length > 0 && (
            <>
              <div className="eyebrow" style={{ padding: '10px 18px 4px' }}>正文命中</div>
              {res.hits.map((h, i) => (
                <div
                  key={`${h.id}-${i}`}
                  className="cmdk-row"
                  onClick={() => {
                    onClose()
                    navigate(`/s/${encodeURIComponent(h.id)}${h.timestampSec != null ? `?t=${h.timestampSec}` : ''}`)
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    <span className={`type-dot ${h.kind}`} />
                    <span>{h.snippet}</span>
                  </span>
                  {h.timestampSec != null ? <span className="ts-chip">▶ {formatTime(h.timestampSec)}</span> : <span className="nav-count">{h.author}</span>}
                </div>
              ))}
            </>
          )}

          {res && res.sources.length > 0 && (
            <>
              <div className="eyebrow" style={{ padding: '10px 18px 4px' }}>源卡片</div>
              {res.sources.slice(0, 8).map(s => (
                <div key={s.id} className="cmdk-row" onClick={() => { onClose(); navigate(`/s/${encodeURIComponent(s.id)}`) }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    <span className={`type-dot ${s.kind}`} />
                    <span>{s.title}</span>
                  </span>
                  <span className="nav-count">{s.author} · {s.published}</span>
                </div>
              ))}
            </>
          )}

          {!query.trim() && (
            <>
              <div className="eyebrow" style={{ padding: '6px 18px 4px' }}>快捷跳转与命令</div>
              <div className="cmdk-row" onClick={() => { onClose(); navigate('/') }}><span>⌂ 书房首页</span><span className="nav-count">/</span></div>
              <div className="cmdk-row" onClick={() => { onClose(); navigate('/library') }}><span>▤ 全部卡片库</span><span className="nav-count">/library</span></div>
              <div className="cmdk-row" onClick={() => { onClose(); navigate('/inbox') }}><span>⇣ 采集队列</span><span className="nav-count">/inbox</span></div>
              <div className="cmdk-row" onClick={() => { onClose(); navigate('/settings') }}><span>⚙ 设置（输出语言 / 模型 / 媒体）</span><span className="nav-count">/settings</span></div>
              <div className="cmdk-row" onClick={() => { onToggleTheme(); onClose() }}><span>◐ 切换 Paper 纸感亮色 / Graphite 精致暗色</span><span className="nav-count">主题</span></div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
