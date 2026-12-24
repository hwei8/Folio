// Persistent Job Worker: Capture -> Extract -> 1M Multimodal Summarize -> Commit A (Card) -> Commit B (Wiki)
// Guarantees temporary media cleanup and serialized Wiki Git writes.

import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { renderCardToMarkdown } from './contracts.mjs'
import { cleanupJobCache, downloadAndCompressAudio, extractHighSignalKeyframes, fetchVideoViaYtDlp, fetchWebArticleFallback } from './media.mjs'
import { summarizeEvidenceBundle, transcribeAudioFile } from './summarizer.mjs'

const execFileAsync = promisify(execFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const INGEST_SCRIPT = path.join(ROOT_DIR, 'wiki-builder', 'ingest.mjs')

export class FolioWorker extends EventEmitter {
  constructor ({ db, wikiDir, cacheDir, skipWikiCompile = false, skipGit = false }) {
    super()
    this.db = db
    this.wikiDir = wikiDir
    this.cacheDir = cacheDir
    this.skipWikiCompile = skipWikiCompile
    this.skipGit = skipGit
    this.running = false
    this._timer = null
  }

  start () {
    const recovered = this.db.recoverInterruptedJobs()
    if (recovered > 0) console.log(`[worker] Recovered ${recovered} interrupted job(s).`)
    this.kick()
    this._timer = setInterval(() => this.kick(), 4000)
  }

  stop () {
    if (this._timer) clearInterval(this._timer)
    this._timer = null
  }

  kick () {
    if (this.running) return
    const next = this.db.getNextQueuedJob()
    if (!next) return
    this.running = true
    this._processJob(next)
      .catch(err => console.error('[worker] unexpected error:', err))
      .finally(() => {
        this.running = false
        setImmediate(() => this.kick())
      })
  }

  _emitJob (job) {
    this.emit('job', job)
  }

  _update (jobId, patch) {
    const updated = this.db.updateJob(jobId, patch)
    this._emitJob(updated)
    return updated
  }

  async _processJob (job) {
    const payload = job.payload
    const jobCacheDir = path.join(this.cacheDir, job.id)
    const warnings = [...(payload.coverage?.warnings || [])]

    try {
      this._update(job.id, { captureStatus: 'fetching', progress: 15, stageMessage: '准备原始素材与元数据…' })

      const bundle = {
        sourceId: job.sourceId,
        kind: job.kind,
        platform: job.platform,
        url: payload.url,
        canonicalUrl: payload.canonicalUrl || payload.url,
        capturedAt: payload.capturedAt,
        metadata: { ...(payload.metadata || {}) },
        transcriptSegments: payload.video?.transcript?.segments || [],
        blocks: payload.blocks || [],
        posts: payload.posts || [],
        frames: [],
        coverage: payload.coverage || {}
      }

      // ── Step 1: Fill missing fields cleanly (Chrome Extension first, audio transcription / yt-dlp fallback second)
      if (bundle.kind === 'video') {
        let hasSubs = bundle.transcriptSegments.length > 0
        const audioStreamUrl = payload.video?.audioStreamUrl || ''

        if (!hasSubs && audioStreamUrl) {
          this._update(job.id, { captureStatus: 'extracting', progress: 32, stageMessage: '无平台字幕，正在下载低码率音频并多模态转写…', warnings })
          try {
            const audio = await downloadAndCompressAudio(audioStreamUrl, jobCacheDir, { referer: bundle.canonicalUrl })
            this._update(job.id, { captureStatus: 'extracting', progress: 48, stageMessage: `音频压缩完成（${(audio.bytes / 1024 / 1024).toFixed(1)} MB），云端转写中…` })
            const segs = await transcribeAudioFile(audio.filePath, { format: audio.format, title: bundle.metadata.title })
            if (segs.length > 0) {
              bundle.transcriptSegments = segs
              hasSubs = true
            }
          } catch (audioErr) {
            warnings.push(`音频流转写失败：${String(audioErr.message || audioErr).slice(0, 120)}`)
          }
        }

        if (!hasSubs || !bundle.metadata.title) {
          this._update(job.id, { captureStatus: 'extracting', progress: 30, stageMessage: hasSubs ? '补齐视频元数据…' : '浏览器未获字幕，尝试 yt-dlp 兜底…' })
          const fb = await fetchVideoViaYtDlp(bundle.canonicalUrl, jobCacheDir, {
            needSubtitles: !hasSubs,
            needVideo: Boolean(process.env.FOLIO_EXTRACT_KEYFRAMES === '1')
          })
          if (!fb.available) {
            if (fb.warning) warnings.push(fb.warning)
          } else {
            if (!bundle.metadata.title && fb.metadata.title) bundle.metadata.title = fb.metadata.title
            if (!bundle.metadata.author && fb.metadata.author) bundle.metadata.author = fb.metadata.author
            if (!bundle.metadata.publishedAt && fb.metadata.publishedAt) bundle.metadata.publishedAt = fb.metadata.publishedAt
            if (!bundle.metadata.durationMs && fb.metadata.durationMs) bundle.metadata.durationMs = fb.metadata.durationMs
            if (!hasSubs && fb.transcriptSegments.length > 0) bundle.transcriptSegments = fb.transcriptSegments
            if (fb.videoPath) {
              this._update(job.id, { captureStatus: 'extracting', progress: 45, stageMessage: 'FFmpeg 场景与语义锚点抽帧中…' })
              const assetDir = path.join(this.wikiDir, 'assets', bundle.sourceId)
              bundle.frames = await extractHighSignalKeyframes(fb.videoPath, assetDir, {
                transcriptSegments: bundle.transcriptSegments
              })
            }
          }
        }
      } else if (bundle.kind === 'article' && bundle.blocks.length === 0) {
        this._update(job.id, { captureStatus: 'extracting', progress: 35, stageMessage: '服务端抓取网页正文…' })
        const web = await fetchWebArticleFallback(bundle.canonicalUrl)
        if (!bundle.metadata.title) bundle.metadata.title = web.title
        if (!bundle.metadata.author) bundle.metadata.author = web.author
        if (!bundle.metadata.publishedAt) bundle.metadata.publishedAt = web.publishedAt
        if (!bundle.metadata.siteName) bundle.metadata.siteName = web.siteName
        bundle.blocks = web.blocks
      }

      if (bundle.metadata.title) {
        this._update(job.id, { title: bundle.metadata.title, warnings })
      }

      // ── Step 2: 1M Single-Pass Multimodal Summarization
      this._update(job.id, { captureStatus: 'summarizing', progress: 60, stageMessage: '1M 上下文多模态提炼卡片中…', warnings })
      const sumRes = await summarizeEvidenceBundle(bundle)

      if (!sumRes.ok) {
        this._update(job.id, {
          captureStatus: sumRes.status || 'needs_capture',
          wikiStatus: 'pending',
          progress: 100,
          stageMessage: sumRes.reason,
          errorMessage: sumRes.reason,
          warnings
        })
        return
      }

      // ── Step 3: Commit A — Immutable Tier 1 Publish (cards/<id>.json + sources/<id>.md + evidence/<id>.json)
      this._update(job.id, { captureStatus: 'validating', progress: 80, stageMessage: '校验引用并写入不可变源卡片…' })
      const card = sumRes.card
      const markdown = renderCardToMarkdown(card)

      const cardsDir = path.join(this.wikiDir, 'cards')
      const sourcesDir = path.join(this.wikiDir, 'sources')
      const evidenceDir = path.join(this.wikiDir, 'evidence')
      fs.mkdirSync(cardsDir, { recursive: true })
      fs.mkdirSync(sourcesDir, { recursive: true })
      fs.mkdirSync(evidenceDir, { recursive: true })

      fs.writeFileSync(path.join(cardsDir, `${card.id}.json`), JSON.stringify(card, null, 2) + '\n', 'utf8')
      fs.writeFileSync(path.join(sourcesDir, `${card.id}.md`), markdown, 'utf8')
      fs.writeFileSync(path.join(evidenceDir, `${card.id}.json`), JSON.stringify({
        sourceId: card.id,
        kind: card.kind,
        platform: card.platform,
        url: card.url,
        capturedAt: bundle.capturedAt,
        transcriptSegments: bundle.transcriptSegments,
        blocks: bundle.blocks,
        posts: bundle.posts,
        frames: (card.frames || [])
      }, null, 2) + '\n', 'utf8')

      // Immediately update SQLite FTS5 index so user can read & search right away!
      this.db.upsertDoc({
        id: card.id,
        docType: 'source',
        kind: card.kind,
        platform: card.platform,
        title: card.title,
        author: card.author,
        published: card.published,
        duration: card.duration || '',
        tldr: card.tldr || '',
        topics: [],
        tags: card.tags || [],
        quality: card.quality || 'complete',
        body: markdown,
        updatedAt: card.capturedAt
      })

      if (!this.skipGit) {
        await this._gitCommitScoped([
          `cards/${card.id}.json`,
          `sources/${card.id}.md`,
          `evidence/${card.id}.json`
        ], `source(${card.kind}): publish ${card.id}`)
      }

      this._update(job.id, {
        title: card.title,
        captureStatus: 'published',
        wikiStatus: this.skipWikiCompile ? 'card_only' : 'pending',
        progress: 90,
        stageMessage: '源卡片已发布可阅读，正在增量路由至 Wiki…',
        warnings: card.warnings || warnings
      })

      // ── Step 4: Commit B — Decoupled Wiki Incremental Ingestion (failure NEVER breaks published card!)
      if (!this.skipWikiCompile && fs.existsSync(path.join(this.wikiDir, 'wiki-manifest.json'))) {
        try {
          const ingestArgs = [INGEST_SCRIPT, '--wiki-dir', this.wikiDir, '--ingest-card', card.id]
          if (job.pinTopic) ingestArgs.push('--pin', `${card.id}:${job.pinTopic}`)
          if (this.skipGit) ingestArgs.push('--skip-git')

          const { stdout } = await execFileAsync(process.execPath, ingestArgs, { timeout: 180000 })
          let wikiStatus = 'card_only'
          if (stdout.includes('[needs-review]')) wikiStatus = 'needs_review'
          else if (stdout.includes('[keep-prose]')) wikiStatus = 'corroborating'
          else if (stdout.includes('✔ wiki/')) wikiStatus = 'updated'

          this.db.rebuildIndexFromWiki(this.wikiDir)
          this._update(job.id, {
            wikiStatus,
            progress: 100,
            stageMessage: wikiStatus === 'updated'
              ? '已完成：源卡片发布并增量更新专题手册'
              : wikiStatus === 'corroborating'
                ? '已完成：源卡片发布，已挂为重复印证来源'
                : wikiStatus === 'needs_review'
                  ? '已完成：源卡片发布，专题差异待人工复核'
                  : '已完成：源卡片发布（仅存卡片库）'
          })
          this.emit('wiki-updated', { sourceId: card.id, wikiStatus })
        } catch (wikiErr) {
          this._update(job.id, {
            wikiStatus: 'failed',
            progress: 100,
            stageMessage: `源卡片已发布，但专题增量更新失败：${String(wikiErr.message || wikiErr).slice(0, 120)}`
          })
        }
      } else {
        this._update(job.id, { progress: 100, stageMessage: '已完成：源卡片已发布' })
      }
    } catch (err) {
      this._update(job.id, {
        captureStatus: 'failed',
        progress: 100,
        stageMessage: `处理失败：${String(err.message || err).slice(0, 180)}`,
        errorMessage: String(err.message || err)
      })
    } finally {
      cleanupJobCache(jobCacheDir)
    }
  }

  async _gitCommitScoped (relPaths, message) {
    try {
      const existing = relPaths.filter(p => fs.existsSync(path.join(this.wikiDir, p)))
      if (existing.length === 0) return
      await execFileAsync('git', ['-C', this.wikiDir, 'add', '--', ...existing])
      const { stdout } = await execFileAsync('git', ['-C', this.wikiDir, 'diff', '--cached', '--name-only'])
      if (!stdout.trim()) return
      await execFileAsync('git', ['-C', this.wikiDir, 'commit', '-m', message])
    } catch {
      // Non-fatal if wikiDir isn't a git repo
    }
  }
}
