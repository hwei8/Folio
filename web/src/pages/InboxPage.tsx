import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { RotateCcw, Trash2 } from 'lucide-react'
import { api, kindLabel, type JobItem, type TopicSummary } from '../api'

interface InboxPageProps {
  topics: TopicSummary[]
  jobs: JobItem[]
  onRefreshJobs: () => void
}

export function InboxPage ({ topics, jobs, onRefreshJobs }: InboxPageProps) {
  const [url, setUrl] = useState('')
  const [pinTopic, setPinTopic] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => { onRefreshJobs() }, [onRefreshJobs])

  async function handleSubmit (e: React.FormEvent) {
    e.preventDefault()
    if (!url.trim()) return
    setSubmitting(true)
    setNotice('')
    try {
      const r = await api.submitCapture({ url: url.trim(), pinTopic: pinTopic || undefined })
      setUrl('')
      setNotice(r.alreadyExists ? `该链接已在库中：${r.title || r.sourceId}` : `已加入采集队列：${r.sourceId}`)
      onRefreshJobs()
    } catch (err) {
      setNotice(`提交失败：${String(err)}`)
    } finally {
      setSubmitting(false)
    }
  }

  const active = jobs.filter(j => !['published', 'failed', 'needs_capture'].includes(j.captureStatus))
  const failed = jobs.filter(j => ['failed', 'needs_capture'].includes(j.captureStatus))
  const done = jobs.filter(j => j.captureStatus === 'published')

  return (
    <div className="page-container" style={{ maxWidth: 780 }}>
      <div className="eyebrow" style={{ padding: '0 0 6px' }}>采集队列 · Inbox</div>
      <h1 className="article-title" style={{ marginTop: 0 }}>粘贴链接或由 Chrome 扩展捕获</h1>

      <form onSubmit={handleSubmit} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 24 }}>
        <input
          className="input-inline"
          style={{ flex: '1 1 320px' }}
          value={url}
          onChange={e => setUrl(e.target.value)}
          placeholder="粘贴 B站 / YouTube / Reddit / X / 新闻文章链接…"
        />
        <select className="select-inline" value={pinTopic} onChange={e => setPinTopic(e.target.value)}>
          <option value="">自动路由（默认）</option>
          {topics.map(t => <option key={t.slug} value={t.slug}>归入：{t.title}</option>)}
        </select>
        <button type="submit" className="icon-btn primary" disabled={submitting}>
          {submitting ? '提交中…' : '加入队列'}
        </button>
      </form>

      {notice && (
        <div style={{ marginBottom: 16, padding: '8px 14px', borderRadius: 8, background: 'var(--surface-2)', fontSize: 13 }}>
          {notice}
        </div>
      )}

      {active.length > 0 && (
        <section style={{ marginBottom: 24 }}>
          <div className="eyebrow" style={{ padding: '0 0 8px' }}>进行中 · {active.length}</div>
          {active.map(j => (
            <div key={j.id} className="job-card">
              <div className="lib-title">
                <span className={`type-dot ${j.kind}`} />
                <span>{j.title || j.url}</span>
              </div>
              <div className="stage-bar">
                <span style={{ color: 'var(--accent)', fontWeight: 600 }}>◌ {j.captureStatus} ({j.progress}%)</span>
                <span style={{ color: 'var(--ink-2)' }}>{j.stageMessage}</span>
              </div>
              {j.warnings.length > 0 && (
                <div style={{ fontSize: 12.5, color: 'var(--warn)' }}>⚠ {j.warnings.join('；')}</div>
              )}
            </div>
          ))}
        </section>
      )}

      {failed.length > 0 && (
        <section style={{ marginBottom: 24 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <div className="eyebrow" style={{ padding: 0 }}>需补采 / 失败 · {failed.length}</div>
            <button
              type="button"
              className="icon-btn bordered"
              style={{ color: 'var(--danger)' }}
              onClick={() => api.clearFailedJobs().then(onRefreshJobs)}
            >
              <Trash2 size={13} /> 清空全部失败
            </button>
          </div>
          {failed.map(j => (
            <div key={j.id} className="job-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <div className="lib-title" style={{ minWidth: 0, flex: 1 }}>
                  <span className={`type-dot ${j.kind}`} />
                  <span>{j.title || j.url}</span>
                </div>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  <button type="button" className="icon-btn bordered" onClick={() => api.retryJob(j.id).then(onRefreshJobs)}>
                    <RotateCcw size={13} /> 重试
                  </button>
                  <button
                    type="button"
                    className="icon-btn bordered"
                    style={{ color: 'var(--danger)' }}
                    title="删除此条记录"
                    onClick={() => api.deleteJob(j.id).then(onRefreshJobs)}
                  >
                    <Trash2 size={13} /> 删除
                  </button>
                </div>
              </div>
              <div style={{ fontSize: 13, color: 'var(--danger)', marginTop: 6 }}>✕ {j.errorMessage || j.stageMessage}</div>
            </div>
          ))}
        </section>
      )}

      <section>
        <div className="eyebrow" style={{ padding: '0 0 8px' }}>已完成 · {done.length}</div>
        {done.length === 0 && <div style={{ color: 'var(--ink-3)', fontSize: 13.5 }}>暂无已完成的在线采集任务（历史 148 篇卡片已在卡片库中）。</div>}
        {done.map(j => (
          <div key={j.id} className="job-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="lib-title"><span className={`type-dot ${j.kind}`} /><span>{j.title}</span></div>
              <div style={{ fontSize: 12, color: 'var(--ink-3)', marginTop: 4 }}>
                {kindLabel(j.kind)} · Wiki 状态：{j.wikiStatus} · {j.stageMessage}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
              <Link to={`/s/${encodeURIComponent(j.sourceId)}`} className="icon-btn bordered" style={{ textDecoration: 'none' }}>
                阅读 →
              </Link>
              <button
                type="button"
                className="icon-btn bordered"
                title="从队列移除（不删已发布卡片）"
                onClick={() => api.deleteJob(j.id).then(onRefreshJobs)}
              >
                <Trash2 size={13} />
              </button>
            </div>
          </div>
        ))}
      </section>
    </div>
  )
}
