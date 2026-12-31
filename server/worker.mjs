// Persistent Job Worker: Capture -> Extract -> 1M Multimodal Summarize -> Commit A (Card) -> Commit B (Wiki)
// Guarantees temporary media cleanup and serialized Wiki Git writes.

import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { loadManifestTopicsMap, loadUnifiedCard, renderCardToMarkdown, parseFrontmatter } from './contracts.mjs'
import {
  cleanupJobCache,
  downloadAndCompressAudio,
  downloadVideoForKeyframes,
  extractHighSignalKeyframes,
  extractKeyframesAtTimestamps,
  extractKeyframesFromRemoteUrl,
  fetchBilibiliPublicView,
  fetchVideoViaYtDlp,
  fetchWebArticleFallback,
  fetchXFallback,
  fetchYouTubeInnertube,
  resolveYtDlpVideoStreamUrl
} from './media.mjs'
import { classifyVideoTier, isIgnoredTag, planLectureStructureAndFrames, summarizeEvidenceBundle, transcribeAudioFile } from './summarizer.mjs'
import { DEFAULT_IGNORED_TAGS, DEFAULT_SETTINGS } from './settings.mjs'

const execFileAsync = promisify(execFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const INGEST_SCRIPT = path.join(ROOT_DIR, 'wiki-builder', 'ingest.mjs')

export class FolioWorker extends EventEmitter {
  constructor ({ db, settings = null, wikiDir, cacheDir, skipWikiCompile = false, skipGit = false }) {
    super()
    this.db = db
    this.settings = settings
    this.wikiDir = wikiDir
    this.cacheDir = cacheDir
    this.skipWikiCompile = skipWikiCompile
    this.skipGit = skipGit
    this.running = false
    this._timer = null
  }

  _snapshotSettings () {
    return this.settings ? this.settings.snapshot().settings : JSON.parse(JSON.stringify(DEFAULT_SETTINGS))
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

  _collectTopTags (limit = 40, ignoredTags = DEFAULT_IGNORED_TAGS) {
    const counts = new Map()
    const cardsDir = path.join(this.wikiDir, 'cards')
    const sourcesDir = path.join(this.wikiDir, 'sources')
    const seen = new Set()
    if (fs.existsSync(cardsDir)) {
      for (const f of fs.readdirSync(cardsDir)) {
        if (!f.endsWith('.json')) continue
        seen.add(f.slice(0, -5))
        try {
          const c = JSON.parse(fs.readFileSync(path.join(cardsDir, f), 'utf8'))
          for (const t of c.tags || []) {
            const s = String(t || '').trim()
            if (s && !isIgnoredTag(s, ignoredTags)) counts.set(s, (counts.get(s) || 0) + 1)
          }
        } catch {}
      }
    }
    if (fs.existsSync(sourcesDir)) {
      for (const f of fs.readdirSync(sourcesDir)) {
        if (!f.endsWith('.md')) continue
        const id = f.slice(0, -3)
        if (seen.has(id)) continue
        try {
          const { meta } = parseFrontmatter(fs.readFileSync(path.join(sourcesDir, f), 'utf8'))
          for (const t of Array.isArray(meta.tags) ? meta.tags : []) {
            const s = String(t || '').trim()
            if (s && !isIgnoredTag(s, ignoredTags)) counts.set(s, (counts.get(s) || 0) + 1)
          }
        } catch {}
      }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([t]) => t)
  }

  async _processRegenerateJob (job, cfg) {
    const sourceId = job.sourceId
    const evPath = path.join(this.wikiDir, 'evidence', `${sourceId}.json`)
    if (!fs.existsSync(evPath)) {
      this._update(job.id, {
        captureStatus: 'failed',
        progress: 100,
        stageMessage: '缺少本地原始证据文件，请改用「从原站重新采集」',
        errorMessage: 'Evidence file not found'
      })
      return
    }

    const langLabel = cfg.output.language === 'en' ? 'English' : cfg.output.language === 'source' ? '保持原文' : '简体中文'
    this._update(job.id, {
      captureStatus: 'extracting',
      progress: 20,
      stageMessage: `正在加载本地证据，准备按「${langLabel}」重新生成卡片…`
    })

    const evidence = JSON.parse(fs.readFileSync(evPath, 'utf8'))
    const { sourceToTopics } = loadManifestTopicsMap(this.wikiDir)
    const oldCard = loadUnifiedCard(this.wikiDir, sourceId, sourceToTopics)

    // Reconstruct metadata cleanly (older evidence files didn't save metadata; fall back to oldCard!)
    const evMeta = evidence.metadata || {}
    const metadata = {
      title: oldCard?.originalTitle || evMeta.title || oldCard?.title || sourceId,
      author: evMeta.author || oldCard?.author || '',
      publishedAt: evMeta.publishedAt || oldCard?.published || '',
      siteName: evMeta.siteName || oldCard?.siteName || '',
      description: evMeta.description || '',
      durationMs: evMeta.durationMs || 0,
      subreddit: evMeta.subreddit || (evidence.platform === 'reddit' ? oldCard?.author : ''),
      score: evMeta.score ?? oldCard?.score ?? 0,
      commentCount: evMeta.commentCount ?? oldCard?.commentCount ?? 0,
      tags: evMeta.tags || oldCard?.tags || []
    }

    // Reuse already-saved WebP keyframes on disk (never re-scrape or re-download)
    const existingFrames = []
    for (const f of evidence.frames || oldCard?.frames || []) {
      const fid = f?.id
      if (!fid) continue
      const assetAbs = path.join(this.wikiDir, 'assets', sourceId, `${fid}.webp`)
      if (fs.existsSync(assetAbs)) {
        existingFrames.push({ id: fid, t: Number(f.t || 0), filePath: assetAbs })
      }
    }

    const bundle = {
      sourceId,
      kind: evidence.kind || oldCard?.kind || job.kind || 'article',
      platform: evidence.platform || oldCard?.platform || job.platform || 'web',
      url: evidence.url || oldCard?.url || job.url || '',
      canonicalUrl: evidence.canonicalUrl || evidence.url || oldCard?.url || job.url || '',
      capturedAt: oldCard?.capturedAt || evidence.capturedAt || new Date().toISOString(),
      metadata,
      transcriptSegments: evidence.transcriptSegments || [],
      blocks: evidence.blocks || [],
      posts: evidence.posts || [],
      frames: existingFrames,
      existingTags: this._collectTopTags(40, cfg.output.ignoredTags),
      coverage: evidence.coverage || {}
    }

    // For medium/long videos, re-run Stage-1 planner so lecture/standard videos keep full chapter restoration!
    if (bundle.kind === 'video' && bundle.transcriptSegments.length > 0) {
      const tierInfo = classifyVideoTier(bundle, cfg)
      if (tierInfo.tier === 'lecture' || tierInfo.tier === 'standard') {
        this._update(job.id, {
          captureStatus: 'extracting',
          progress: 38,
          stageMessage: `正在按「${langLabel}」重新规划${tierInfo.label}章节结构…`
        })
        try {
          bundle.lecturePlan = await planLectureStructureAndFrames(bundle, { settings: cfg })
        } catch (planErr) {
          bundle.coverage.warnings = [
            ...(bundle.coverage.warnings || []),
            `重新规划跳过（回退单轮生成）：${String(planErr.message || planErr).slice(0, 100)}`
          ]
        }
      }
    }

    this._update(job.id, {
      captureStatus: 'summarizing',
      progress: 60,
      stageMessage: `正在按「${langLabel}」重编译卡片（原卡在完成前保持可读）…`
    })

    const sumRes = await summarizeEvidenceBundle(bundle, { settings: cfg })
    if (!sumRes.ok) {
      this._update(job.id, {
        captureStatus: 'failed',
        progress: 100,
        stageMessage: `重新生成中止（原卡未改动）：${sumRes.reason}`,
        errorMessage: sumRes.reason
      })
      return
    }

    this._update(job.id, { captureStatus: 'validating', progress: 84, stageMessage: '校验语言护栏并原子覆盖卡片…' })
    const card = sumRes.card

    // Preserve user tags & original capture timestamp unless explicitly asked to refresh tags
    card.capturedAt = oldCard?.capturedAt || evidence.capturedAt || card.capturedAt
    if (job.payload?.options?.preserveTags !== false && Array.isArray(oldCard?.tags) && oldCard.tags.length > 0) {
      card.tags = oldCard.tags
    }

    // Keep only frames that exist in assets/<sourceId>/
    if (Array.isArray(card.frames) && card.frames.length > 0) {
      card.frames = card.frames.filter(f => fs.existsSync(path.join(this.wikiDir, 'assets', card.id, `${f.id}.webp`)))
      const keptIds = new Set(card.frames.map(f => f.id))
      if (Array.isArray(card.sections)) {
        for (const sec of card.sections) {
          if (Array.isArray(sec.frames)) sec.frames = sec.frames.filter(fid => keptIds.has(fid))
        }
      }
    }

    const markdown = renderCardToMarkdown(card)
    const cardsDir = path.join(this.wikiDir, 'cards')
    const sourcesDir = path.join(this.wikiDir, 'sources')
    fs.mkdirSync(cardsDir, { recursive: true })
    fs.mkdirSync(sourcesDir, { recursive: true })

    fs.writeFileSync(path.join(cardsDir, `${card.id}.json`), JSON.stringify(card, null, 2) + '\n', 'utf8')
    fs.writeFileSync(path.join(sourcesDir, `${card.id}.md`), markdown, 'utf8')

    const existingTopics = sourceToTopics.get(card.id) || oldCard?.topics || []
    const searchableTitle = card.originalTitle && card.originalTitle !== card.title
      ? `${card.title} (${card.originalTitle})`
      : card.title

    this.db.upsertDoc({
      id: card.id,
      docType: 'source',
      kind: card.kind,
      platform: card.platform,
      title: searchableTitle,
      author: card.author,
      published: card.published,
      duration: card.duration || '',
      tldr: card.tldr || '',
      topics: existingTopics,
      tags: card.tags || [],
      quality: card.quality || 'complete',
      body: markdown,
      updatedAt: card.capturedAt
    })

    if (!this.skipGit) {
      await this._gitCommitScoped(
        [`cards/${card.id}.json`, `sources/${card.id}.md`],
        `source(${card.kind}): regenerate ${card.id} (${cfg.output.language})`
      )
    }

    this._update(job.id, {
      title: card.title,
      captureStatus: 'published',
      wikiStatus: 'none',
      progress: 100,
      stageMessage: `已按「${langLabel}」重新生成卡片`,
      warnings: card.warnings || []
    })
    this.emit('wiki-updated', { sourceId: card.id, regenerated: true })
  }

  async _processJob (job) {
    const cfg = this._snapshotSettings()
    if (job.operation === 'regenerate') {
      try {
        await this._processRegenerateJob(job, cfg)
      } catch (err) {
        this._update(job.id, {
          captureStatus: 'failed',
          progress: 100,
          stageMessage: `重新生成失败（原卡未改动）：${String(err.message || err).slice(0, 180)}`,
          errorMessage: String(err.message || err)
        })
      }
      return
    }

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
        existingTags: this._collectTopTags(40, cfg.output.ignoredTags),
        coverage: payload.coverage || {}
      }

      // ── Step 1: Fill missing fields cleanly (Chrome Extension first, Bilibili Server-IP DASH / yt-dlp fallback second)
      const candidateFramesDir = path.join(jobCacheDir, 'candidate_frames')
      const extractFramesEnabled = cfg.media.extractKeyframes !== false
      const transcribeEnabled = cfg.media.transcribeAudio !== false
      const canUsePaidAudio = transcribeEnabled && (cfg.llm.allowPaidFallback !== false || cfg.llm.provider === 'openrouter')

      if (bundle.kind === 'video') {
        let hasSubs = bundle.transcriptSegments.length > 0
        const bvid = bundle.platform === 'bilibili'
          ? (payload.externalId || (bundle.canonicalUrl.match(/(BV[0-9A-Za-z]+)/)?.[1] || ''))
          : ''
        let cid = String(payload.video?.part?.cid || '')
        const pIndex = Number(payload.video?.part?.index || 1)

        // If Bilibili metadata or cid is missing (e.g. pasted via Web Cmd+K), fetch public view info directly
        if (bundle.platform === 'bilibili' && bvid && (!cid || !bundle.metadata.title)) {
          try {
            const view = await fetchBilibiliPublicView(bvid, pIndex)
            if (view) {
              if (!cid && view.cid) cid = view.cid
              if (!bundle.metadata.title && view.title) bundle.metadata.title = view.title
              if (!bundle.metadata.author && view.author) bundle.metadata.author = view.author
              if (!bundle.metadata.publishedAt && view.publishedAt) bundle.metadata.publishedAt = view.publishedAt
              if (!bundle.metadata.description && view.description) bundle.metadata.description = view.description
              if (!bundle.metadata.durationMs && view.durationMs) bundle.metadata.durationMs = view.durationMs
            }
          } catch {}
        }

        const audioStreamUrls = [
          ...(Array.isArray(payload.video?.audioStreamUrls) ? payload.video.audioStreamUrls : []),
          ...(payload.video?.audioStreamUrl ? [payload.video.audioStreamUrl] : [])
        ]
        const videoStreamUrls = Array.isArray(payload.video?.videoStreamUrls) ? payload.video.videoStreamUrls : []

        // 1a. Audio transcription when no platform subtitles exist (Bilibili: extension URLs -> server-IP playurl fallback)
        if (!hasSubs && (audioStreamUrls.length > 0 || (bundle.platform === 'bilibili' && bvid && cid))) {
          if (!canUsePaidAudio) {
            warnings.push('已跳过无字幕云端音频转写（当前设置已关闭云端转写或付费后备）')
          } else {
            this._update(job.id, { captureStatus: 'extracting', progress: 26, stageMessage: '无平台字幕，正在获取低码率音频并多模态转写…', warnings })
            try {
              const audio = await downloadAndCompressAudio(audioStreamUrls, jobCacheDir, {
                referer: bundle.canonicalUrl,
                bvid,
                cid
              })
              this._update(job.id, { captureStatus: 'extracting', progress: 40, stageMessage: `音频压缩完成（${(audio.bytes / 1024 / 1024).toFixed(1)} MB），云端转写中…` })
              const segs = await transcribeAudioFile(audio.filePath, { format: audio.format, title: bundle.metadata.title })
              if (segs.length > 0) {
                bundle.transcriptSegments = segs
                hasSubs = true
              }
            } catch (audioErr) {
              warnings.push(`音频流转写失败：${String(audioErr.message || audioErr).slice(0, 140)}`)
            }
          }
        }

        // 1a-yt. YouTube native Innertube metadata + full timestamped captions (~1.5s)
        if (bundle.platform === 'youtube') {
          const ytId = payload.externalId || (bundle.canonicalUrl.match(/(?:v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{6,})/)?.[1] || '')
          if (ytId && (!hasSubs || !bundle.metadata.title || !bundle.metadata.durationMs)) {
            this._update(job.id, { captureStatus: 'extracting', progress: 22, stageMessage: '正在通过 YouTube Innertube 获取元数据与完整字幕…', warnings })
            try {
              const yt = await fetchYouTubeInnertube(ytId, { subtitleLanguages: cfg.media.subtitleLanguages })
              if (yt) {
                if (!bundle.metadata.title && yt.metadata.title) bundle.metadata.title = yt.metadata.title
                if (!bundle.metadata.author && yt.metadata.author) bundle.metadata.author = yt.metadata.author
                if (!bundle.metadata.publishedAt && yt.metadata.publishedAt) bundle.metadata.publishedAt = yt.metadata.publishedAt
                if (!bundle.metadata.description && yt.metadata.description) bundle.metadata.description = yt.metadata.description
                if (!bundle.metadata.durationMs && yt.metadata.durationMs) bundle.metadata.durationMs = yt.metadata.durationMs
                if (!hasSubs && yt.transcriptSegments.length > 0) {
                  bundle.transcriptSegments = yt.transcriptSegments
                  hasSubs = true
                }
              }
            } catch (ytErr) {
              warnings.push(`YouTube Innertube 获取失败：${String(ytErr.message || ytErr).slice(0, 100)}`)
            }
          }
        }

        // 1b. For medium/long videos (>=12m or >=4.5k chars), run Stage-1 planner to split chapters & request exact visual timestamps!
        const tierInfo = classifyVideoTier(bundle, cfg)
        let requestedFrameTs = []
        if (hasSubs && (tierInfo.tier === 'lecture' || tierInfo.tier === 'standard')) {
          this._update(job.id, {
            captureStatus: 'extracting',
            progress: 34,
            stageMessage: `识别为${tierInfo.label}（${Math.max(1, Math.round(tierInfo.durationSec / 60))} 分钟），正在规划章节结构并点名关键画面…`,
            warnings
          })
          try {
            const plan = await planLectureStructureAndFrames(bundle, { settings: cfg })
            bundle.lecturePlan = plan
            bundle.plannedOutline = plan.outline
            if (plan.mismatch) {
              this._update(job.id, {
                captureStatus: 'needs_capture',
                wikiStatus: 'none',
                progress: 100,
                stageMessage: `字幕与视频标题明显不匹配（已拦截）：${plan.mismatchReason}`,
                errorMessage: plan.mismatchReason,
                warnings
              })
              return
            }
            requestedFrameTs = (plan.frameRequests || []).map(r => r.t)
          } catch (planErr) {
            warnings.push(`第一阶段章节规划跳过（回退常规抽帧）：${String(planErr.message || planErr).slice(0, 100)}`)
          }
        }

        // 1c-bili. High-signal FFmpeg keyframe extraction for Bilibili DASH streams
        if (extractFramesEnabled && bundle.platform === 'bilibili' && (videoStreamUrls.length > 0 || (bvid && cid))) {
          this._update(job.id, { captureStatus: 'extracting', progress: 46, stageMessage: '正在拉取轻量视频流并提取关键帧…', warnings })
          try {
            const dl = await downloadVideoForKeyframes(videoStreamUrls, jobCacheDir, {
              referer: bundle.canonicalUrl,
              bvid,
              cid
            })
            if (dl?.filePath) {
              bundle.frames = requestedFrameTs.length >= 6
                ? await extractKeyframesAtTimestamps(dl.filePath, requestedFrameTs, candidateFramesDir, { isRemote: false, maxFrames: tierInfo.maxFrames })
                : await extractHighSignalKeyframes(dl.filePath, candidateFramesDir, {
                  transcriptSegments: bundle.transcriptSegments,
                  durationMs: bundle.metadata.durationMs,
                  maxFrames: tierInfo.maxFrames
                })
              try { fs.unlinkSync(dl.filePath) } catch {}
              this._update(job.id, { captureStatus: 'extracting', progress: 55, stageMessage: `已提取 ${bundle.frames.length} 张候选关键帧，准备多模态精炼…`, warnings })
            }
          } catch (frameErr) {
            warnings.push(`视频关键帧提取跳过：${String(frameErr.message || frameErr).slice(0, 120)}`)
          }
        }

        // 1c-yt. Remote HTTP-Range 720p keyframe seek for YouTube (zero full-video download!)
        if (extractFramesEnabled && bundle.platform === 'youtube' && bundle.frames.length === 0) {
          this._update(job.id, {
            captureStatus: 'extracting',
            progress: 46,
            stageMessage: requestedFrameTs.length >= 6
              ? `正在远程定点抽取模型点名的 ${requestedFrameTs.length} 张 720p 课程 PPT（免全量下载）…`
              : '正在远程定点抽取 YouTube 720p 关键帧（免全量下载）…',
            warnings
          })
          try {
            const streamUrl = await resolveYtDlpVideoStreamUrl(bundle.canonicalUrl)
            if (streamUrl) {
              bundle.frames = requestedFrameTs.length >= 6
                ? await extractKeyframesAtTimestamps(streamUrl, requestedFrameTs, candidateFramesDir, { isRemote: true, maxFrames: tierInfo.maxFrames })
                : await extractKeyframesFromRemoteUrl(streamUrl, candidateFramesDir, {
                  transcriptSegments: bundle.transcriptSegments,
                  durationMs: bundle.metadata.durationMs,
                  maxFrames: tierInfo.maxFrames
                })
              if (bundle.frames.length > 0) {
                this._update(job.id, { captureStatus: 'extracting', progress: 55, stageMessage: `已远程抽取 ${bundle.frames.length} 张 720p 候选关键帧，准备生成${tierInfo.label}…`, warnings })
              }
            }
          } catch (frameErr) {
            warnings.push(`YouTube 关键帧远程抽取跳过：${String(frameErr.message || frameErr).slice(0, 120)}`)
          }
        }

        // 1d. yt-dlp fallback for YouTube / non-Bilibili videos (or if transcript/frames still missing)
        if (!hasSubs || !bundle.metadata.title || (extractFramesEnabled && bundle.frames.length === 0 && bundle.platform !== 'bilibili')) {
          if (bundle.platform !== 'bilibili' || !hasSubs) {
            this._update(job.id, { captureStatus: 'extracting', progress: 35, stageMessage: hasSubs ? '尝试 yt-dlp 提取关键帧与元数据…' : '尝试 yt-dlp 兜底抓取字幕…' })
            const fb = await fetchVideoViaYtDlp(bundle.canonicalUrl, jobCacheDir, {
              needSubtitles: !hasSubs,
              needVideo: extractFramesEnabled && bundle.frames.length === 0,
              subtitleLanguages: cfg.media.subtitleLanguages
            })
            if (!fb.available) {
              if (!hasSubs && fb.warning) warnings.push(fb.warning)
            } else {
              if (!bundle.metadata.title && fb.metadata.title) bundle.metadata.title = fb.metadata.title
              if (!bundle.metadata.author && fb.metadata.author) bundle.metadata.author = fb.metadata.author
              if (!bundle.metadata.publishedAt && fb.metadata.publishedAt) bundle.metadata.publishedAt = fb.metadata.publishedAt
              if (!bundle.metadata.durationMs && fb.metadata.durationMs) bundle.metadata.durationMs = fb.metadata.durationMs
              if (!hasSubs && fb.transcriptSegments.length > 0) {
                bundle.transcriptSegments = fb.transcriptSegments
                hasSubs = true
              }
              if (fb.videoPath && bundle.frames.length === 0) {
                this._update(job.id, { captureStatus: 'extracting', progress: 50, stageMessage: 'FFmpeg 场景与语义锚点抽帧中…' })
                bundle.frames = await extractHighSignalKeyframes(fb.videoPath, candidateFramesDir, {
                  transcriptSegments: bundle.transcriptSegments,
                  durationMs: bundle.metadata.durationMs,
                  maxFrames: tierInfo.maxFrames
                })
                try { fs.unlinkSync(fb.videoPath) } catch {}
              }
            }
          }
        }
      } else if (bundle.platform === 'x' && bundle.posts.length === 0 && bundle.blocks.length === 0) {
        this._update(job.id, { captureStatus: 'extracting', progress: 35, stageMessage: '正在通过 X 服务端兜底拉取推文/长文正文…' })
        const xData = await fetchXFallback(bundle.canonicalUrl)
        if (xData) {
          if (xData.kind === 'article' && xData.blocks.length > 0) {
            bundle.kind = 'article'
            bundle.blocks = xData.blocks
          } else if (xData.posts.length > 0) {
            bundle.posts = xData.posts
          }
          if (xData.metadata.title) bundle.metadata.title = xData.metadata.title
          if (xData.metadata.author) bundle.metadata.author = xData.metadata.author
          if (xData.metadata.publishedAt) bundle.metadata.publishedAt = xData.metadata.publishedAt
          if (xData.metadata.siteName) bundle.metadata.siteName = xData.metadata.siteName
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
      const sumRes = await summarizeEvidenceBundle(bundle, { settings: cfg })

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

      // ── Step 3: Commit A — Immutable Tier 1 Publish (cards/<id>.json + sources/<id>.md + evidence/<id>.json + selected WebP frames)
      this._update(job.id, { captureStatus: 'validating', progress: 80, stageMessage: '校验引用并写入不可变源卡片与精选关键帧…' })
      const card = sumRes.card

      // Persist ONLY the high-signal WebP keyframes actually chosen by the multimodal model
      const keptFrames = []
      if (Array.isArray(card.frames) && card.frames.length > 0) {
        const assetDir = path.join(this.wikiDir, 'assets', card.id)
        fs.mkdirSync(assetDir, { recursive: true })
        for (const f of card.frames) {
          const srcWebp = path.join(candidateFramesDir, `${f.id}.webp`)
          const dstWebp = path.join(assetDir, `${f.id}.webp`)
          if (fs.existsSync(srcWebp)) {
            fs.copyFileSync(srcWebp, dstWebp)
            keptFrames.push(f)
          }
        }
        card.frames = keptFrames
        const keptIds = new Set(keptFrames.map(f => f.id))
        if (Array.isArray(card.sections)) {
          for (const sec of card.sections) {
            if (Array.isArray(sec.frames)) sec.frames = sec.frames.filter(fid => keptIds.has(fid))
          }
        }
      }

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
        canonicalUrl: bundle.canonicalUrl || card.url,
        capturedAt: bundle.capturedAt,
        metadata: bundle.metadata,
        coverage: bundle.coverage,
        transcriptSegments: bundle.transcriptSegments,
        blocks: bundle.blocks,
        posts: bundle.posts,
        frames: (card.frames || [])
      }, null, 2) + '\n', 'utf8')

      // Immediately update SQLite FTS5 index so user can read & search right away!
      const { sourceToTopics } = loadManifestTopicsMap(this.wikiDir)
      const searchableTitle = card.originalTitle && card.originalTitle !== card.title
        ? `${card.title} (${card.originalTitle})`
        : card.title
      this.db.upsertDoc({
        id: card.id,
        docType: 'source',
        kind: card.kind,
        platform: card.platform,
        title: searchableTitle,
        author: card.author,
        published: card.published,
        duration: card.duration || '',
        tldr: card.tldr || '',
        topics: sourceToTopics.get(card.id) || [],
        tags: card.tags || [],
        quality: card.quality || 'complete',
        body: markdown,
        updatedAt: card.capturedAt
      })

      if (!this.skipGit) {
        const commitPaths = [
          `cards/${card.id}.json`,
          `sources/${card.id}.md`,
          `evidence/${card.id}.json`
        ]
        if (keptFrames.length > 0) commitPaths.push(`assets/${card.id}`)
        await this._gitCommitScoped(commitPaths, `source(${card.kind}): publish ${card.id}`)
      }

      this._update(job.id, {
        title: card.title,
        captureStatus: 'published',
        wikiStatus: 'none',
        progress: 100,
        stageMessage: `已完成：高密度结构化卡片已发布${card.tags?.length ? `（Tag：${card.tags.slice(0, 4).join(' / ')}）` : ''}`,
        warnings: card.warnings || warnings
      })
      this.emit('wiki-updated', { sourceId: card.id, publishedCard: true })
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
