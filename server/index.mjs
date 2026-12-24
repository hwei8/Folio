#!/usr/bin/env node
// Folio Unified HTTP + SSE Server (Zero external dependencies, Node >= 22)
// Serves:
//   - /api/v1/*   REST + SSE API (captures, jobs, sources, topics, search, progress)
//   - /assets/*   Static WebP keyframes & article figures from my-wiki/assets/
//   - /*          Built Folio React SPA from web/dist/

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { FolioDb } from './db.mjs'
import { FolioWorker } from './worker.mjs'
import { loadManifestTopicsMap, loadUnifiedCard, normalizeCapturePayload, parseFrontmatter } from './contracts.mjs'

const execFileAsync = promisify(execFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const INGEST_SCRIPT = path.join(ROOT_DIR, 'wiki-builder', 'ingest.mjs')

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon'
}

function jsonResp (res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS'
  })
  res.end(body)
}

async function readJsonBody (req, maxBytes = 15 * 1024 * 1024) {
  const chunks = []
  let total = 0
  for await (const ch of req) {
    total += ch.length
    if (total > maxBytes) throw new Error('Request payload too large')
    chunks.push(ch)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  return raw ? JSON.parse(raw) : {}
}

function safeResolveUnder (baseDir, relPath) {
  const resolved = path.resolve(baseDir, relPath.replace(/^\/+/, ''))
  if (!resolved.startsWith(path.resolve(baseDir))) return null
  return resolved
}

export function createFolioServer ({
  wikiDir = process.env.FOLIO_WIKI_DIR || path.join(ROOT_DIR, 'my-wiki'),
  dataDir = process.env.FOLIO_DATA_DIR || path.join(ROOT_DIR, 'data'),
  webDistDir = path.join(ROOT_DIR, 'web', 'dist'),
  apiToken = process.env.FOLIO_TOKEN || '',
  skipWikiCompile = false,
  skipGit = false
} = {}) {
  const db = new FolioDb(path.join(dataDir, 'app.sqlite'))
  const indexStats = db.rebuildIndexFromWiki(wikiDir)
  console.log(`[folio] Indexed ${indexStats.wikiCount} topics + ${indexStats.sourceCount} sources in ${indexStats.ms}ms`)

  const worker = new FolioWorker({
    db,
    wikiDir,
    cacheDir: path.join(dataDir, 'cache', 'jobs'),
    skipWikiCompile,
    skipGit
  })
  worker.start()

  // SSE subscribers
  const sseClients = new Set()
  const broadcast = (event, data) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const res of sseClients) {
      try { res.write(payload) } catch { sseClients.delete(res) }
    }
  }
  worker.on('job', job => broadcast('job', sanitizeJob(job)))
  worker.on('wiki-updated', info => broadcast('wiki-updated', info))

  function sanitizeJob (job) {
    const { payload, ...rest } = job
    return rest
  }

  function listTopicsSummary () {
    const { manifest } = loadManifestTopicsMap(wikiDir)
    return (manifest.topics || []).map(t => {
      const wikiPath = path.join(wikiDir, 'wiki', `${t.slug}.md`)
      let meta = {}
      let thesisLead = t.description || ''
      if (fs.existsSync(wikiPath)) {
        const parsed = parseFrontmatter(fs.readFileSync(wikiPath, 'utf8'))
        meta = parsed.meta
        const m = parsed.body.match(/>\s*\*\*30\s*秒结论卡\*\*[\s\S]*?\n>\s*\*\*([^*\n]+)\*\*/) ||
          parsed.body.match(/>\s*\*\*30\s*秒结论卡\*\*[\s\S]*?\n>\s*([^\n]+)/)
        if (m) thesisLead = m[1].replace(/^[-*]\s*/, '').replace(/\*\*/g, '').trim()
      }
      return {
        slug: t.slug,
        title: t.title || t.slug,
        description: t.description || '',
        thesisLead,
        volatility: t.volatility || meta.volatility || 'fast',
        include: t.include || '',
        exclude: t.exclude || '',
        sourceOldest: meta.source_oldest || '',
        sourceNewest: meta.source_newest || '',
        compiledAt: meta.compiled_at || '',
        lastChange: t.lastChangeSummary || meta.last_change || '',
        lastGateError: t.lastGateError || '',
        sourceCount: (t.sourceIds || []).length,
        unadoptedCount: (t.unadoptedSources || []).length,
        sourceIds: t.sourceIds || [],
        unadoptedSources: t.unadoptedSources || []
      }
    })
  }

  function validDateKey (d) {
    const s = String(d || '').trim().slice(0, 10)
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : ''
  }

  function listAllSources ({ kind = '', topic = '', status = '', q = '', sort = 'newest', limit = 200, offset = 0 } = {}) {
    const { sourceToTopics } = loadManifestTopicsMap(wikiDir)
    const ids = new Set()
    for (const sub of ['cards', 'sources']) {
      const dir = path.join(wikiDir, sub)
      if (!fs.existsSync(dir)) continue
      for (const f of fs.readdirSync(dir)) {
        if (sub === 'cards' && f.endsWith('.json')) ids.add(f.slice(0, -5))
        if (sub === 'sources' && f.endsWith('.md')) ids.add(f.slice(0, -3))
      }
    }

    const qLower = String(q || '').trim().toLowerCase()
    const items = []
    for (const id of ids) {
      const card = loadUnifiedCard(wikiDir, id, sourceToTopics)
      if (!card) continue
      if (kind && card.kind !== kind) continue
      if (topic && !(card.topics || []).includes(topic)) continue
      if (status === 'unclassified' && (card.topics || []).length > 0) continue
      if (status === 'partial' && card.quality === 'complete') continue
      if (qLower) {
        const hay = `${card.title} ${card.author} ${card.tldr || ''} ${(card.tags || []).join(' ')}`.toLowerCase()
        if (!hay.includes(qLower)) continue
      }
      const firstFrame = card.frames?.[0]?.assetPath || ''
      let capturedAt = card.capturedAt || ''
      if (!capturedAt) {
        const statTarget = fs.existsSync(path.join(wikiDir, 'cards', `${id}.json`))
          ? path.join(wikiDir, 'cards', `${id}.json`)
          : path.join(wikiDir, 'sources', `${id}.md`)
        try { capturedAt = fs.statSync(statTarget).mtime.toISOString() } catch {}
      }
      items.push({
        id: card.id,
        kind: card.kind,
        platform: card.platform,
        title: card.title,
        author: card.author,
        published: card.published,
        capturedAt,
        duration: card.duration || '',
        readMinutes: card.readMinutes || 0,
        commentCount: card.commentCount || 0,
        score: card.score || 0,
        tweetCount: card.tweetCount || 0,
        tldr: card.tldr || card.verdict?.text || card.thesis?.text || card.thesis || '',
        topics: card.topics || [],
        quality: card.quality || 'complete',
        thumbnail: firstFrame ? `/${firstFrame}` : ''
      })
    }

    if (sort === 'oldest') {
      items.sort((a, b) => {
        const da = validDateKey(a.published)
        const dbDate = validDateKey(b.published)
        if (da && dbDate && da !== dbDate) return da.localeCompare(dbDate)
        if (da && !dbDate) return -1
        if (!da && dbDate) return 1
        return (a.capturedAt || '').localeCompare(b.capturedAt || '') || a.id.localeCompare(b.id)
      })
    } else if (sort === 'captured') {
      items.sort((a, b) => (b.capturedAt || '').localeCompare(a.capturedAt || '') || a.id.localeCompare(b.id))
    } else if (sort === 'title') {
      items.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'zh-Hans-CN') || a.id.localeCompare(b.id))
    } else {
      // Default: newest first (valid YYYY-MM-DD descending, unknown pushed to bottom)
      items.sort((a, b) => {
        const da = validDateKey(a.published)
        const dbDate = validDateKey(b.published)
        if (da && dbDate && da !== dbDate) return dbDate.localeCompare(da)
        if (da && !dbDate) return -1
        if (!da && dbDate) return 1
        return (b.capturedAt || '').localeCompare(a.capturedAt || '') || a.id.localeCompare(b.id)
      })
    }

    return {
      total: items.length,
      counts: {
        all: items.length,
        video: items.filter(i => i.kind === 'video').length,
        discussion: items.filter(i => i.kind === 'discussion').length,
        thread: items.filter(i => i.kind === 'thread').length,
        article: items.filter(i => i.kind === 'article').length
      },
      items: items.slice(offset, offset + limit)
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
          'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS'
        })
        return res.end()
      }

      const urlObj = new URL(req.url, 'http://localhost')
      const pathname = decodeURIComponent(urlObj.pathname)

      // Optional bearer token check for API endpoints (when deployed on NAS)
      if (apiToken && pathname.startsWith('/api/')) {
        const auth = req.headers.authorization || ''
        if (auth !== `Bearer ${apiToken}`) return jsonResp(res, 401, { error: 'Unauthorized' })
      }

      // ── Health ──
      if (req.method === 'GET' && pathname === '/api/v1/health') {
        return jsonResp(res, 200, {
          ok: true,
          wikiDir,
          topics: listTopicsSummary().length,
          sources: listAllSources({ limit: 1 }).total,
          activeJobs: db.listJobs(30).filter(j => !['published', 'failed', 'needs_capture'].includes(j.captureStatus)).length
        })
      }

      // ── SSE Live Events ──
      if (req.method === 'GET' && pathname === '/api/v1/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*'
        })
        res.write('event: connected\ndata: {"ok":true}\n\n')
        sseClients.add(res)
        req.on('close', () => sseClients.delete(res))
        return
      }

      // ── Read-only Check if URL already exists in library (for Extension popup) ──
      if (req.method === 'GET' && pathname === '/api/v1/check') {
        const rawUrl = urlObj.searchParams.get('url') || ''
        if (!rawUrl) return jsonResp(res, 200, { exists: false })
        try {
          const normalized = normalizeCapturePayload({ url: rawUrl })
          const { sourceToTopics } = loadManifestTopicsMap(wikiDir)
          const existing = loadUnifiedCard(wikiDir, normalized.sourceId, sourceToTopics)
          if (existing) {
            return jsonResp(res, 200, { exists: true, sourceId: existing.id, title: existing.title, topics: existing.topics })
          }
          return jsonResp(res, 200, { exists: false, sourceId: normalized.sourceId, kind: normalized.kind, platform: normalized.platform })
        } catch {
          return jsonResp(res, 200, { exists: false })
        }
      }

      // ── Captures (Extension + Web Cmd+K) ──
      if (req.method === 'POST' && pathname === '/api/v1/captures') {
        const raw = await readJsonBody(req)
        const payload = normalizeCapturePayload(raw)
        const { sourceToTopics } = loadManifestTopicsMap(wikiDir)
        const existingCard = loadUnifiedCard(wikiDir, payload.sourceId, sourceToTopics)

        if (existingCard && !raw.force) {
          return jsonResp(res, 200, {
            alreadyExists: true,
            sourceId: existingCard.id,
            title: existingCard.title,
            topics: existingCard.topics
          })
        }

        const job = db.createOrGetJob(payload)
        worker.kick()
        return jsonResp(res, 202, { job: sanitizeJob(job), sourceId: payload.sourceId })
      }

      // ── Jobs ──
      if (req.method === 'GET' && pathname === '/api/v1/jobs') {
        const limit = Math.min(100, Number(urlObj.searchParams.get('limit') || 40))
        return jsonResp(res, 200, { jobs: db.listJobs(limit).map(sanitizeJob) })
      }
      if (req.method === 'DELETE' && pathname === '/api/v1/jobs') {
        const deleted = db.clearFailedJobs()
        broadcast('job', { cleared: deleted })
        return jsonResp(res, 200, { ok: true, deleted })
      }
      const jobMatch = pathname.match(/^\/api\/v1\/jobs\/([^/]+)$/)
      if (req.method === 'GET' && jobMatch) {
        const job = db.getJob(jobMatch[1])
        return job ? jsonResp(res, 200, { job: sanitizeJob(job) }) : jsonResp(res, 404, { error: 'Job not found' })
      }
      if (req.method === 'DELETE' && jobMatch) {
        const ok = db.deleteJob(jobMatch[1])
        if (ok) broadcast('job', { deletedId: jobMatch[1] })
        return ok ? jsonResp(res, 200, { ok: true, id: jobMatch[1] }) : jsonResp(res, 404, { error: 'Job not found' })
      }
      const jobRetryMatch = pathname.match(/^\/api\/v1\/jobs\/([^/]+)\/retry$/)
      if (req.method === 'POST' && jobRetryMatch) {
        const job = db.getJob(jobRetryMatch[1])
        if (!job) return jsonResp(res, 404, { error: 'Job not found' })
        const updated = db.updateJob(job.id, { captureStatus: 'queued', errorMessage: '', stageMessage: '手动重试排队中', progress: 5 })
        worker.kick()
        return jsonResp(res, 202, { job: sanitizeJob(updated) })
      }

      // ── Sources ──
      if (req.method === 'GET' && pathname === '/api/v1/sources') {
        return jsonResp(res, 200, listAllSources({
          kind: urlObj.searchParams.get('kind') || '',
          topic: urlObj.searchParams.get('topic') || '',
          status: urlObj.searchParams.get('status') || '',
          q: urlObj.searchParams.get('q') || '',
          sort: urlObj.searchParams.get('sort') || 'newest',
          limit: Number(urlObj.searchParams.get('limit') || 200),
          offset: Number(urlObj.searchParams.get('offset') || 0)
        }))
      }
      const srcEvidenceMatch = pathname.match(/^\/api\/v1\/sources\/([^/]+)\/evidence$/)
      if (req.method === 'GET' && srcEvidenceMatch) {
        const id = srcEvidenceMatch[1]
        const evPath = safeResolveUnder(path.join(wikiDir, 'evidence'), `${id}.json`)
        if (!evPath || !fs.existsSync(evPath)) return jsonResp(res, 404, { error: 'Evidence not found' })
        return jsonResp(res, 200, JSON.parse(fs.readFileSync(evPath, 'utf8')))
      }
      const srcTopicsMatch = pathname.match(/^\/api\/v1\/sources\/([^/]+)\/topics$/)
      if (req.method === 'POST' && srcTopicsMatch) {
        const id = srcTopicsMatch[1]
        const body = await readJsonBody(req)
        const desired = new Set(Array.isArray(body.topics) ? body.topics.map(String) : [])
        const { manifest } = loadManifestTopicsMap(wikiDir)
        const changed = []
        for (const t of manifest.topics || []) {
          const had = (t.sourceIds || []).includes(id)
          const want = desired.has(t.slug)
          if (want && !had) {
            t.sourceIds.push(id)
            t.excludedSourceIds = (t.excludedSourceIds || []).filter(x => x !== id)
            changed.push(t.slug)
          } else if (!want && had) {
            t.sourceIds = t.sourceIds.filter(x => x !== id)
            t.unadoptedSources = (t.unadoptedSources || []).filter(u => u.id !== id)
            t.excludedSourceIds = [...new Set([...(t.excludedSourceIds || []), id])]
            changed.push(t.slug)
          }
        }
        manifest.updatedAt = new Date().toISOString()
        fs.writeFileSync(path.join(wikiDir, 'wiki-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
        db.rebuildIndexFromWiki(wikiDir)
        broadcast('wiki-updated', { sourceId: id, changedTopics: changed })
        return jsonResp(res, 200, { ok: true, id, topics: [...desired], changedTopics: changed })
      }
      const srcMatch = pathname.match(/^\/api\/v1\/sources\/([^/]+)$/)
      if (req.method === 'GET' && srcMatch) {
        const { sourceToTopics } = loadManifestTopicsMap(wikiDir)
        const card = loadUnifiedCard(wikiDir, srcMatch[1], sourceToTopics)
        return card ? jsonResp(res, 200, { source: card }) : jsonResp(res, 404, { error: 'Source not found' })
      }
      if (req.method === 'DELETE' && srcMatch) {
        const id = srcMatch[1]
        const cardFile = safeResolveUnder(path.join(wikiDir, 'cards'), `${id}.json`)
        const sourceFile = safeResolveUnder(path.join(wikiDir, 'sources'), `${id}.md`)
        const evidenceFile = safeResolveUnder(path.join(wikiDir, 'evidence'), `${id}.json`)
        const assetsDir = safeResolveUnder(path.join(wikiDir, 'assets'), id)

        const targets = [cardFile, sourceFile, evidenceFile, assetsDir].filter(Boolean)
        const existed = targets.some(p => fs.existsSync(p))
        if (!existed) return jsonResp(res, 404, { error: 'Source not found' })

        for (const p of targets) {
          if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true })
        }

        // Remove membership from wiki-manifest.json if present
        const { manifest } = loadManifestTopicsMap(wikiDir)
        let manifestChanged = false
        for (const t of manifest.topics || []) {
          const beforeS = (t.sourceIds || []).length
          const beforeU = (t.unadoptedSources || []).length
          const beforeE = (t.excludedSourceIds || []).length
          t.sourceIds = (t.sourceIds || []).filter(x => x !== id)
          t.unadoptedSources = (t.unadoptedSources || []).filter(u => u.id !== id)
          t.excludedSourceIds = (t.excludedSourceIds || []).filter(x => x !== id)
          if (t.sourceIds.length !== beforeS || t.unadoptedSources.length !== beforeU || t.excludedSourceIds.length !== beforeE) {
            manifestChanged = true
          }
        }
        if (manifestChanged) {
          manifest.updatedAt = new Date().toISOString()
          fs.writeFileSync(path.join(wikiDir, 'wiki-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
        }

        db.rebuildIndexFromWiki(wikiDir)

        if (!skipGit) {
          try {
            const rels = [`cards/${id}.json`, `sources/${id}.md`, `evidence/${id}.json`, `assets/${id}`]
            if (manifestChanged) rels.push('wiki-manifest.json')
            await execFileAsync('git', ['-C', wikiDir, 'add', '-A', '--', ...rels])
            const { stdout } = await execFileAsync('git', ['-C', wikiDir, 'diff', '--cached', '--name-only'])
            if (stdout.trim()) {
              await execFileAsync('git', ['-C', wikiDir, 'commit', '-m', `source: delete ${id}`])
            }
          } catch {}
        }

        broadcast('wiki-updated', { deletedSourceId: id })
        return jsonResp(res, 200, { ok: true, id })
      }

      // ── Topics (Wiki Handbooks) ──
      if (req.method === 'GET' && pathname === '/api/v1/topics') {
        return jsonResp(res, 200, { topics: listTopicsSummary() })
      }
      if (req.method === 'POST' && pathname === '/api/v1/topics') {
        const body = await readJsonBody(req)
        const title = String(body.title || '').trim()
        if (!title) return jsonResp(res, 400, { error: 'Topic title is required' })
        const slug = String(body.slug || title).replace(/[\\/:*?"<>|\s]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
        const { manifest } = loadManifestTopicsMap(wikiDir)
        if ((manifest.topics || []).some(t => t.slug === slug)) {
          return jsonResp(res, 409, { error: `Topic "${slug}" already exists` })
        }
        const newTopic = {
          slug,
          title,
          description: String(body.description || '').trim(),
          volatility: body.volatility === 'evergreen' ? 'evergreen' : 'fast',
          include: String(body.include || body.description || title).trim(),
          exclude: String(body.exclude || '').trim(),
          sourceIds: Array.isArray(body.sourceIds) ? body.sourceIds : [],
          excludedSourceIds: [],
          unadoptedSources: []
        }
        manifest.topics.push(newTopic)
        manifest.updatedAt = new Date().toISOString()
        fs.writeFileSync(path.join(wikiDir, 'wiki-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
        return jsonResp(res, 201, { topic: newTopic })
      }
      const topicRecompileMatch = pathname.match(/^\/api\/v1\/topics\/([^/]+)\/recompile$/)
      if (req.method === 'POST' && topicRecompileMatch) {
        const slug = topicRecompileMatch[1]
        const args = [INGEST_SCRIPT, '--wiki-dir', wikiDir, '--recompile', slug, '--force-overwrite-edited']
        if (skipGit) args.push('--skip-git')
        execFileAsync(process.execPath, args, { timeout: 180000 })
          .then(() => {
            db.rebuildIndexFromWiki(wikiDir)
            broadcast('wiki-updated', { slug, recompiled: true })
          })
          .catch(err => broadcast('wiki-updated', { slug, error: String(err.message || err) }))
        return jsonResp(res, 202, { ok: true, slug, status: 'recompiling' })
      }
      const topicMatch = pathname.match(/^\/api\/v1\/topics\/([^/]+)$/)
      if (req.method === 'GET' && topicMatch) {
        const slug = topicMatch[1]
        const summary = listTopicsSummary().find(t => t.slug === slug)
        const wikiPath = safeResolveUnder(path.join(wikiDir, 'wiki'), `${slug}.md`)
        if (!summary && (!wikiPath || !fs.existsSync(wikiPath))) return jsonResp(res, 404, { error: 'Topic not found' })
        const raw = wikiPath && fs.existsSync(wikiPath) ? fs.readFileSync(wikiPath, 'utf8') : ''
        const { meta, body } = parseFrontmatter(raw)
        const { sourceToTopics } = loadManifestTopicsMap(wikiDir)
        const orderedIds = Array.isArray(meta.sources) ? meta.sources : (summary?.sourceIds || [])
        const refs = orderedIds.map((sid, idx) => {
          const c = loadUnifiedCard(wikiDir, sid, sourceToTopics)
          return {
            num: idx + 1,
            id: sid,
            kind: c?.kind || 'video',
            title: c?.title || sid,
            author: c?.author || '',
            published: c?.published || '',
            duration: c?.duration || '',
            tldr: c?.tldr || '',
            url: c?.url || ''
          }
        })
        return jsonResp(res, 200, {
          topic: {
            ...(summary || { slug, title: meta.title || slug }),
            body,
            refs
          }
        })
      }

      // ── Search (Cmd+K) ──
      if (req.method === 'GET' && pathname === '/api/v1/search') {
        const q = urlObj.searchParams.get('q') || ''
        const kind = urlObj.searchParams.get('kind') || ''
        const topic = urlObj.searchParams.get('topic') || ''
        return jsonResp(res, 200, db.search(q, { kind, topic }))
      }

      // ── Reading Progress ──
      if (req.method === 'GET' && pathname === '/api/v1/progress') {
        return jsonResp(res, 200, { items: db.getRecentProgress(6) })
      }
      if (req.method === 'POST' && pathname === '/api/v1/progress') {
        const body = await readJsonBody(req)
        if (!body.docId) return jsonResp(res, 400, { error: 'docId required' })
        db.saveProgress(body.docId, body.docType || 'source', body.progress || 0, body.lastAnchor || '')
        return jsonResp(res, 200, { ok: true })
      }

      // ── Static Assets (check web/dist/assets first, then my-wiki/assets) ──
      if (req.method === 'GET' && pathname.startsWith('/assets/')) {
        const rel = pathname.slice('/assets/'.length)
        const webAsset = safeResolveUnder(path.join(webDistDir, 'assets'), rel)
        const wikiAsset = safeResolveUnder(path.join(wikiDir, 'assets'), rel)
        const hit = [webAsset, wikiAsset].find(p => p && fs.existsSync(p) && fs.statSync(p).isFile())
        if (hit) {
          const ext = path.extname(hit).toLowerCase()
          res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'public, max-age=86400' })
          return fs.createReadStream(hit).pipe(res)
        }
        return jsonResp(res, 404, { error: 'Asset not found' })
      }

      // ── Static Frontend SPA (web/dist/*) ──
      if (req.method === 'GET' && fs.existsSync(webDistDir)) {
        const candidate = safeResolveUnder(webDistDir, pathname === '/' ? 'index.html' : pathname)
        if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          const ext = path.extname(candidate).toLowerCase()
          res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' })
          return fs.createReadStream(candidate).pipe(res)
        }
        const spaIndex = path.join(webDistDir, 'index.html')
        if (fs.existsSync(spaIndex)) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          return fs.createReadStream(spaIndex).pipe(res)
        }
      }

      return jsonResp(res, 404, { error: 'Not found' })
    } catch (err) {
      console.error('[api error]', err)
      return jsonResp(res, 500, { error: String(err.message || err) })
    }
  })

  return { server, db, worker }
}

// Direct CLI boot
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const host = process.env.FOLIO_HOST || '127.0.0.1'
  const port = Number(process.env.FOLIO_PORT || 3790)
  const { server } = createFolioServer()
  server.listen(port, host, () => {
    console.log(`[folio] Server listening at http://${host}:${port}`)
  })
}
