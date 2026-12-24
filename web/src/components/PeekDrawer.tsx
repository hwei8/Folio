import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ExternalLink, X } from 'lucide-react'
import { api, formatTime, kindLabel, type UnifiedCard } from '../api'

interface PeekDrawerProps {
  sourceId: string | null
  onClose: () => void
}

export function PeekDrawer ({ sourceId, onClose }: PeekDrawerProps) {
  const [card, setCard] = useState<UnifiedCard | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!sourceId) return
    setLoading(true)
    api.getSource(sourceId)
      .then(res => setCard(res.source))
      .catch(() => setCard(null))
      .finally(() => setLoading(false))
  }, [sourceId])

  useEffect(() => {
    if (!sourceId) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sourceId, onClose])

  if (!sourceId) return null

  return (
    <div className="peek-backdrop" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <aside className="peek-drawer" aria-label="来源快速预览">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--ink-3)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {card && <span className={`type-dot ${card.kind}`} />}
            {card ? `${kindLabel(card.kind)} · 溯源预览` : '加载中…'}
          </span>
          <button type="button" className="icon-btn bordered" onClick={onClose}>
            <X size={14} /> Esc
          </button>
        </div>

        {loading && <div style={{ color: 'var(--ink-3)', padding: '20px 0' }}>正在加载源卡片…</div>}

        {!loading && card && (
          <>
            <h3 style={{ fontFamily: 'var(--font-serif)', fontSize: 20, margin: 0, lineHeight: 1.35 }}>{card.title}</h3>
            <div className="meta-row" style={{ marginBottom: 4 }}>
              <span>{card.author}</span>
              <span>·</span>
              <span>{card.published}</span>
              {card.duration && <><span>·</span><span>{card.duration}</span></>}
            </div>

            {card.tldr && (
              <div className="conclusion-box" style={{ padding: '12px 14px', marginBottom: 4 }}>
                <p style={{ margin: 0, fontSize: 14, lineHeight: 1.65 }}>{card.tldr}</p>
              </div>
            )}

            {card.frames && card.frames.length > 0 && (
              <div className="figure-card" style={{ margin: '4px 0' }}>
                <img src={`/${card.frames[0].assetPath}`} alt={card.frames[0].caption} />
                <div className="figure-cap">
                  <span className="ts-chip">▶ {formatTime(card.frames[0].t)}</span>
                  <span>{card.frames[0].caption}</span>
                </div>
              </div>
            )}

            {card.timeline && card.timeline.length > 0 && (
              <div>
                <div className="eyebrow" style={{ padding: '4px 0 6px' }}>关键时间轴</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {card.timeline.slice(0, 6).map((t, idx) => (
                    <div key={idx} style={{ fontSize: 13, display: 'flex', gap: 8, alignItems: 'baseline' }}>
                      <span className="ts-chip">▶ {formatTime(t.t)}</span>
                      <span style={{ color: 'var(--ink-2)' }}>{t.title}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {card.strongest_counter?.why && (
              <div className="counter-callout" style={{ margin: '4px 0', fontSize: 13.5 }}>
                <strong>最强反方：</strong>{card.strongest_counter.why}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, marginTop: 'auto', paddingTop: 12, borderTop: '1px solid var(--rule)' }}>
              <Link to={`/s/${encodeURIComponent(card.id)}`} className="icon-btn primary" onClick={onClose} style={{ textDecoration: 'none' }}>
                打开完整卡片 →
              </Link>
              {card.url && (
                <a href={card.url} target="_blank" rel="noopener noreferrer" className="icon-btn bordered" style={{ textDecoration: 'none' }}>
                  原站打开 <ExternalLink size={13} />
                </a>
              )}
            </div>
          </>
        )}
      </aside>
    </div>
  )
}
