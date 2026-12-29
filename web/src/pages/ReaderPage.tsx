import { useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft, ExternalLink, Play, Tag } from 'lucide-react'
import { api, formatTime, kindLabel, type UnifiedCard } from '../api'
import { MarkdownRenderer } from '../components/MarkdownRenderer'

interface ReaderPageProps {
  serifMode: boolean
  onToggleSerif: () => void
}

function buildEmbedUrl (card: UnifiedCard, startSec: number): string | null {
  if (card.platform === 'youtube') {
    const m = card.id.replace(/^youtube-/, '')
    return `https://www.youtube.com/embed/${encodeURIComponent(m)}?start=${Math.max(0, Math.floor(startSec))}&autoplay=1`
  }
  if (card.platform === 'bilibili') {
    const bv = card.id.replace(/^bilibili-/, '').split('-cid')[0]
    return `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(bv)}&t=${Math.max(0, Math.floor(startSec))}&high_quality=1`
  }
  return null
}

function externalTimeUrl (card: UnifiedCard, sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0))
  if (card.platform === 'bilibili') return `${card.url}${card.url.includes('?') ? '&' : '?'}t=${s}`
  if (card.platform === 'youtube') return `${card.url}${card.url.includes('?') ? '&' : '?'}t=${s}s`
  return card.url
}

export function ReaderPage ({ serifMode, onToggleSerif }: ReaderPageProps) {
  const { id } = useParams<{ id: string }>()
  const [searchParams] = useSearchParams()
  const [card, setCard] = useState<UnifiedCard | null>(null)
  const [loading, setLoading] = useState(true)
  const [tagEditorOpen, setTagEditorOpen] = useState(false)
  const [tagDraft, setTagDraft] = useState('')
  const [playerActive, setPlayerActive] = useState(false)
  const [playerTime, setPlayerTime] = useState(Number(searchParams.get('t') || 0))
  const [lightboxFrame, setLightboxFrame] = useState<{ src: string; caption: string; t: number } | null>(null)
  const [toast, setToast] = useState('')

  useEffect(() => {
    if (!id) return
    setLoading(true)
    setPlayerActive(false)
    setTagEditorOpen(false)
    api.getSource(id)
      .then(r => {
        setCard(r.source)
        setTagDraft((r.source.tags || []).join(', '))
      })
      .catch(() => setCard(null))
      .finally(() => setLoading(false))
  }, [id])

  if (loading) return <div className="page-container" style={{ color: 'var(--ink-3)' }}>加载源卡片…</div>
  if (!card) return <div className="page-container">未找到该卡片。</div>

  const framesById = new Map((card.frames || []).map(f => [f.id, f]))

  function handleSeek (sec: number) {
    setPlayerTime(sec)
    setPlayerActive(true)
  }

  async function saveTags (e: React.FormEvent) {
    e.preventDefault()
    if (!card) return
    const nextTags = [...new Set(tagDraft.split(/[,，、\n]+/).map(s => s.trim()).filter(Boolean))]
    const r = await api.setSourceTags(card.id, nextTags)
    setCard({ ...card, tags: r.tags })
    setTagDraft(r.tags.join(', '))
    setTagEditorOpen(false)
    setToast('✓ Tag 已更新')
    setTimeout(() => setToast(''), 2500)
  }

  const embedUrl = playerActive ? buildEmbedUrl(card, playerTime) : null

  return (
    <div className="page-container">
      <div className="reader-topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Link to="/library" className="icon-btn bordered" style={{ textDecoration: 'none' }}>
            <ArrowLeft size={14} /> 卡片库
          </Link>
          {(card.tags || []).map(tg => (
            <Link key={tg} to={`/library?tag=${encodeURIComponent(tg)}`} className="topic-chip" style={{ textDecoration: 'none' }}>
              #{tg}
            </Link>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, position: 'relative' }}>
          <button type="button" className="icon-btn bordered" onClick={onToggleSerif}>
            Aa {serifMode ? '宋体' : '默认'}
          </button>
          <button type="button" className="icon-btn bordered" onClick={() => setTagEditorOpen(v => !v)}>
            <Tag size={13} /> 编辑 Tag
          </button>
          {card.url && (
            <a href={card.url} target="_blank" rel="noopener noreferrer" className="icon-btn bordered" style={{ textDecoration: 'none' }}>
              原站 <ExternalLink size={13} />
            </a>
          )}

          {tagEditorOpen && (
            <form className="popover-panel" style={{ width: 260 }} onSubmit={e => void saveTags(e)}>
              <div className="eyebrow" style={{ padding: '2px 0 6px' }}>编辑卡片 Tag（逗号分隔）</div>
              <input
                className="input-inline"
                style={{ width: '100%', minWidth: 0 }}
                value={tagDraft}
                onChange={e => setTagDraft(e.target.value)}
                placeholder="AI-Agent, ComfyUI, 评测"
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 8 }}>
                <button type="button" className="icon-btn bordered" onClick={() => setTagEditorOpen(false)}>取消</button>
                <button type="submit" className="icon-btn primary">保存</button>
              </div>
            </form>
          )}
        </div>
      </div>

      {toast && (
        <div style={{ marginBottom: 14, padding: '8px 14px', borderRadius: 8, background: 'var(--accent-soft)', color: 'var(--accent)', fontSize: 13 }}>
          {toast}
        </div>
      )}

      <div className="reader-grid">
        {/* Left TOC */}
        <nav className="reader-toc">
          <div className="eyebrow" style={{ padding: '0 8px 6px' }}>
            {card.kind === 'video' ? '章节与时间轴' : '阅读导航'}
          </div>
          {card.schemaVersion >= 2 && card.sections && card.sections.length > 0 ? (
            <>
              {card.guide && (
                <a href="#s-guide" className="toc-item" style={{ fontWeight: 600 }}>
                  <span className="toc-time">导读</span>
                  全片导读（{card.guideChars ? `${Math.round(card.guideChars / 100) / 10}k字` : '约2k字'}）
                </a>
              )}
              {card.sections.map((s, idx) => (
                <a key={idx} href={`#s-${idx}`} className="toc-item">
                  {s.t_start != null && <span className="toc-time">{formatTime(s.t_start)}</span>}
                  {s.heading}
                </a>
              ))}
              {card.qa && card.qa.length > 0 && (
                <a href="#s-qa" className="toc-item">
                  <span className="toc-time">Q&A</span>
                  课程问答精选（{card.qa.length}）
                </a>
              )}
            </>
          ) : card.timeline && card.timeline.length > 0 ? (
            card.timeline.map((t, idx) => (
              <button
                key={idx}
                type="button"
                className="toc-item"
                style={{ border: 'none', background: 'none', width: '100%', textAlign: 'left', cursor: 'pointer' }}
                onClick={() => handleSeek(t.t)}
              >
                <span className="toc-time">{formatTime(t.t)}</span>
                {t.title}
              </button>
            ))
          ) : null}
        </nav>

        {/* Main 680px Reading Column */}
        <article className={`reader-column ${serifMode ? 'serif-mode' : ''}`}>
          <div className="meta-row" style={{ marginBottom: 6 }}>
            <span className={`type-dot ${card.kind}`} />
            <span>{kindLabel(card.kind)}</span>
            <span>·</span>
            <span>{card.author}</span>
            <span>·</span>
            <span>{card.published}</span>
            {card.duration && <><span>·</span><span>{card.duration}</span></>}
            {card.restoredTranscript ? <><span>·</span><span>导读 + 结构化完整原文</span></> : card.depthTier === 'lecture' && <><span>·</span><span>长课讲义</span></>}
            {card.proseChars ? <><span>·</span><span>约 {card.proseChars.toLocaleString()} 字</span></> : null}
            {card.readMinutes ? <><span>·</span><span>约 {card.readMinutes} 分钟</span></> : null}
          </div>

          <h1 className="article-title">{card.title}</h1>

          {card.warnings && card.warnings.length > 0 && (
            <div className="stale-notice">
              <span>⚠ {card.warnings.join('；')}</span>
            </div>
          )}

          {/* ── Type-Specific Native Renderers ── */}
          {card.schemaVersion >= 2 && card.kind === 'video' && (
            <>
              {(card.tldr || (card.takeaways && card.takeaways.length > 0)) && (
                <div className="conclusion-box">
                  <div className="eyebrow" style={{ marginBottom: 6 }}>
                    {card.depthTier === 'lecture' ? '1 分钟导读' : '核心结论'}
                  </div>
                  {card.tldr && <p className="conclusion-box-lead">{card.tldr}</p>}
                  {card.takeaways && card.takeaways.length > 0 && (
                    <ol style={{ margin: '10px 0 0', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14, lineHeight: 1.65 }}>
                      {card.takeaways.map((tk, i) => (
                        <li key={i}>
                          <a href={`#s-${tk.sectionIndex ?? i}`} style={{ color: 'var(--ink-1)', textDecoration: 'none' }}>
                            {tk.text}
                          </a>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              )}

              {card.guide && (
                <section id="s-guide" style={{ marginBottom: 28, padding: '20px 22px', borderRadius: 10, background: 'var(--surface-2)', border: '1px solid var(--rule)' }}>
                  <div className="eyebrow" style={{ marginBottom: 10 }}>
                    全片导读{card.guideChars ? ` · 约 ${card.guideChars.toLocaleString()} 字` : ''}
                  </div>
                  <div className="prose-body">
                    <MarkdownRenderer markdown={card.guide} />
                  </div>
                </section>
              )}

              {card.data_points && card.data_points.length > 0 && (
                <section style={{ marginBottom: 28 }}>
                  <div className="eyebrow" style={{ marginBottom: 8 }}>关键实验与数据速览</div>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5, lineHeight: 1.5 }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid var(--border-strong)', textAlign: 'left', color: 'var(--ink-2)' }}>
                          <th style={{ padding: '6px 8px 6px 0' }}>指标 / 项目</th>
                          <th style={{ padding: '6px 8px' }}>关键数值</th>
                          <th style={{ padding: '6px 8px' }}>语境与条件</th>
                          <th style={{ padding: '6px 0 6px 8px', whiteSpace: 'nowrap' }}>时点</th>
                        </tr>
                      </thead>
                      <tbody>
                        {card.data_points.map((d, idx) => (
                          <tr key={idx} style={{ borderBottom: '1px solid var(--border)' }}>
                            <td style={{ padding: '7px 8px 7px 0', fontWeight: 500 }}>{d.metric}</td>
                            <td style={{ padding: '7px 8px', fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>{d.value}</td>
                            <td style={{ padding: '7px 8px', color: 'var(--ink-2)' }}>{d.context}</td>
                            <td style={{ padding: '7px 0 7px 8px', whiteSpace: 'nowrap' }}>
                              {d.t != null ? (
                                <button type="button" className="ts-chip" onClick={() => handleSeek(d.t!)}>
                                  ▶ {formatTime(d.t)}
                                </button>
                              ) : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              <div className="prose-body">
                {card.restoredTranscript && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, margin: '8px 0 22px', color: 'var(--ink-3)', fontSize: 12.5, letterSpacing: '0.04em' }}>
                    <span style={{ flex: 1, height: 1, background: 'var(--rule)' }} />
                    <span>完整结构化原文实录（按时间线忠实还原 · 约 {(card.proseChars || 0).toLocaleString()} 字）</span>
                    <span style={{ flex: 1, height: 1, background: 'var(--rule)' }} />
                  </div>
                )}
                {(card.sections || []).map((sec, idx) => (
                  <section key={idx} id={`s-${idx}`}>
                    <h2 style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                      <span>{sec.heading}</span>
                      {sec.t_start != null && (
                        <button type="button" className="ts-chip" onClick={() => handleSeek(sec.t_start!)}>
                          ▶ {formatTime(sec.t_start)}
                        </button>
                      )}
                    </h2>
                    <MarkdownRenderer markdown={sec.prose} />
                    {(sec.frames || []).map(fid => {
                      const f = framesById.get(fid)
                      if (!f) return null
                      return (
                        <figure key={fid} className="figure-card">
                          <img
                            src={`/${f.assetPath}`}
                            alt={f.caption}
                            loading="lazy"
                            onClick={() => setLightboxFrame({ src: `/${f.assetPath}`, caption: f.caption, t: f.t })}
                          />
                          <figcaption className="figure-cap">
                            <button type="button" className="ts-chip" onClick={() => handleSeek(f.t)}>▶ {formatTime(f.t)}</button>
                            <span>{f.caption}</span>
                          </figcaption>
                        </figure>
                      )
                    })}
                  </section>
                ))}

                {card.qa && card.qa.length > 0 && (
                  <section id="s-qa" style={{ marginTop: 32, paddingTop: 20, borderTop: '1px solid var(--border)' }}>
                    <h2>课程问答精选（Q&A）</h2>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, marginTop: 12 }}>
                      {card.qa.map((item, idx) => (
                        <div key={idx} className="comment-quote" style={{ margin: 0 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, marginBottom: 6 }}>
                            <strong style={{ color: 'var(--ink-1)', fontSize: 14.5 }}>Q：{item.q}</strong>
                            {item.t != null && (
                              <button type="button" className="ts-chip" onClick={() => handleSeek(item.t!)}>
                                ▶ {formatTime(item.t)}
                              </button>
                            )}
                          </div>
                          <div style={{ color: 'var(--ink-2)', fontSize: 14.5, lineHeight: 1.75 }}>{item.a}</div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {card.limits && (
                  <div className="counter-callout"><strong>适用边界：</strong>{card.limits}</div>
                )}
              </div>
            </>
          )}

          {card.schemaVersion >= 2 && card.kind === 'discussion' && (
            <>
              {card.verdict && (
                <div className="conclusion-box">
                  <div style={{ fontSize: 12, color: 'var(--ink-2)', marginBottom: 6 }}>
                    讨论结论 · 共识度：<strong>{card.verdict.consensus}</strong>
                  </div>
                  <p className="conclusion-box-lead">{card.verdict.text}</p>
                </div>
              )}
              <div className="prose-body">
                {card.op?.summary && (
                  <section>
                    <h2>主贴在问什么</h2>
                    <p>{card.op.summary}</p>
                    {card.op.quote && <div className="comment-quote">“{card.op.quote}”</div>}
                  </section>
                )}
                {(card.stances || []).map((st, idx) => (
                  <section key={idx}>
                    <h2>{st.label} {st.weightPct != null && <span style={{ fontSize: 13, color: 'var(--ink-3)', fontWeight: 400 }}>· 高赞权重 {st.weightPct}%</span>}</h2>
                    <p>{st.argument}</p>
                    {(st.evidence || []).map((ev, ei) => (
                      <div key={ei} className="comment-quote">
                        <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, color: 'var(--ink-3)', marginBottom: 4 }}>
                          {ev.author || ev.c}{ev.score ? ` · ▲${ev.score}` : ''}
                        </div>
                        <div>“{ev.quote}”</div>
                        {ev.translation && <div style={{ color: 'var(--ink-2)', marginTop: 4, fontSize: 13.5 }}>译：{ev.translation}</div>}
                      </div>
                    ))}
                  </section>
                ))}
                {card.strongest_counter?.why && (
                  <div className="counter-callout">
                    <strong>最强反方{card.strongest_counter.author ? `（${card.strongest_counter.author}）` : ''}：</strong>
                    {card.strongest_counter.why}
                  </div>
                )}
                {card.practical && card.practical.length > 0 && (
                  <section>
                    <h2>可直接用的实操细节</h2>
                    <ul>{card.practical.map((p, i) => <li key={i}>{p.text}</li>)}</ul>
                  </section>
                )}
                {card.open_questions && card.open_questions.length > 0 && (
                  <section>
                    <h2>未解问题</h2>
                    <ul>{card.open_questions.map((q, i) => <li key={i}>{q}</li>)}</ul>
                  </section>
                )}
              </div>
            </>
          )}

          {card.schemaVersion >= 2 && card.kind === 'thread' && (
            <>
              <div className="conclusion-box">
                <p className="conclusion-box-lead">{typeof card.thesis === 'string' ? card.thesis : card.tldr}</p>
              </div>
              <div className="prose-body">
                {(card.chain || []).map((step, idx) => (
                  <section key={idx}>
                    <h2>{idx + 1}. {step.heading || `论证步骤 ${idx + 1}`}</h2>
                    <p>{step.prose}</p>
                  </section>
                ))}
                {card.self_reported && card.self_reported.length > 0 && (
                  <div className="counter-callout">
                    <strong>作者自述（未独立验证）：</strong>
                    <ul style={{ margin: '6px 0 0' }}>{card.self_reported.map((sr, i) => <li key={i}>{sr.text}</li>)}</ul>
                  </div>
                )}
                {card.replies && card.replies.length > 0 && (
                  <section>
                    <h2>高价值纠错与补充</h2>
                    <ul>{card.replies.map((r, i) => <li key={i}><strong>[{r.kind || '补充'}]</strong> {r.text}</li>)}</ul>
                  </section>
                )}
                {card.resources && card.resources.length > 0 && (
                  <section>
                    <h2>提及资源</h2>
                    <ul>{card.resources.map((r, i) => <li key={i}><a href={r.url} target="_blank" rel="noopener noreferrer">{r.title || r.url}</a></li>)}</ul>
                  </section>
                )}
              </div>
            </>
          )}

          {card.schemaVersion >= 2 && card.kind === 'article' && (
            <>
              {typeof card.thesis === 'object' && card.thesis && (
                <div className="conclusion-box">
                  <p className="conclusion-box-lead">{card.thesis.text}</p>
                  {card.thesis.supports && card.thesis.supports.length > 0 && (
                    <ul style={{ margin: '10px 0 0', paddingLeft: 18, fontSize: 14.5 }}>
                      {card.thesis.supports.map((s, i) => <li key={i}>{s}</li>)}
                    </ul>
                  )}
                </div>
              )}
              <div className="prose-body">
                {card.restoredTranscript && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, margin: '8px 0 22px', color: 'var(--ink-3)', fontSize: 12.5, letterSpacing: '0.04em' }}>
                    <span style={{ flex: 1, height: 1, background: 'var(--rule)' }} />
                    <span>完整结构化原文实录（按时间线忠实还原 · 约 {(card.proseChars || 0).toLocaleString()} 字）</span>
                    <span style={{ flex: 1, height: 1, background: 'var(--rule)' }} />
                  </div>
                )}
                {(card.sections || []).map((sec, idx) => (
                  <section key={idx} id={`s-${idx}`}>
                    <h2>{sec.heading}</h2>
                    <p>{sec.prose}</p>
                  </section>
                ))}
                {(card.quotes || []).map((q, idx) => (
                  <div key={idx} className="pull-quote">
                    “{q.text}”
                    {q.translation && <div style={{ fontFamily: 'var(--font-sans)', fontSize: 14, color: 'var(--ink-2)', marginTop: 8 }}>译：{q.translation}</div>}
                  </div>
                ))}
                {card.data && card.data.length > 0 && (
                  <section>
                    <h2>关键数据与事实</h2>
                    <table>
                      <thead><tr><th>数值</th><th>语境</th><th>时点</th></tr></thead>
                      <tbody>
                        {card.data.map((d, i) => <tr key={i}><td><strong>{d.value}</strong></td><td>{d.context}</td><td>{d.as_of || '—'}</td></tr>)}
                      </tbody>
                    </table>
                  </section>
                )}
                {card.stance && <div className="counter-callout"><strong>作者立场与利益相关：</strong>{card.stance}</div>}
              </div>
            </>
          )}

          {/* ── Legacy v1 Markdown Cards (148 existing sources natively supported!) ── */}
          {card.schemaVersion === 1 && (
            <>
              {card.tldr && <div className="conclusion-box"><p className="conclusion-box-lead">{card.tldr}</p></div>}
              <MarkdownRenderer markdown={card.proseMarkdown || card.markdown || ''} onSeekTime={card.kind === 'video' ? handleSeek : undefined} />
            </>
          )}
        </article>

        {/* Right Sticky Dock (Video Player Dock OR Reddit Stance Weights) */}
        <aside className="reader-right">
          {card.kind === 'video' && (
            <div className="dock-box">
              <div className="eyebrow" style={{ padding: '0 0 8px' }}>视频播放坞（按需加载）</div>
              {embedUrl ? (
                <div style={{ aspectRatio: '16 / 9', borderRadius: 6, overflow: 'hidden', background: '#000', marginBottom: 10 }}>
                  <iframe
                    src={embedUrl}
                    title={card.title}
                    style={{ width: '100%', height: '100%', border: 'none' }}
                    allowFullScreen
                  />
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setPlayerActive(true)}
                  style={{
                    width: '100%', aspectRatio: '16 / 9', borderRadius: 6, border: '1px solid var(--rule-2)',
                    background: 'var(--surface-2)', color: 'var(--ink-2)', cursor: 'pointer',
                    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, marginBottom: 10
                  }}
                >
                  <Play size={22} />
                  <span>点击加载内嵌播放器</span>
                </button>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--ink-3)' }}>当前时刻 {formatTime(playerTime)}</span>
                <a href={externalTimeUrl(card, playerTime)} target="_blank" rel="noopener noreferrer">
                  在原站跳转 ↗
                </a>
              </div>
            </div>
          )}

          {card.kind === 'discussion' && card.stances && card.stances.length > 0 && (
            <div className="dock-box">
              <div className="eyebrow" style={{ padding: '0 0 8px' }}>阵营权重（按评论 Score）</div>
              {card.stances.map((st, idx) => (
                <div key={idx} className="stance-bar-row">
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{st.label}</span>
                  <div className="stance-track"><div className="stance-fill" style={{ width: `${st.weightPct || 0}%` }} /></div>
                  <span className="nav-count">{st.weightPct || 0}%</span>
                </div>
              ))}
              <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 10 }}>
                纳入分析 {card.analyzedCommentCount || 0} 条 / 总评论 {card.commentCount || 0}
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* Lightbox for Keyframes */}
      {lightboxFrame && (
        <div className="lightbox-backdrop" onClick={() => setLightboxFrame(null)}>
          <img src={lightboxFrame.src} alt={lightboxFrame.caption} onClick={e => e.stopPropagation()} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 14 }}>
            <button type="button" className="ts-chip" onClick={() => { handleSeek(lightboxFrame.t); setLightboxFrame(null) }}>
              ▶ 跳到 {formatTime(lightboxFrame.t)}
            </button>
            <span>{lightboxFrame.caption}</span>
          </div>
        </div>
      )}
    </div>
  )
}
