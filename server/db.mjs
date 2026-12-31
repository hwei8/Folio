// SQLite WAL + FTS5 (trigram + short-CJK LIKE fallback) + Persistent Job Queue
// Uses Node.js built-in `node:sqlite` (zero native compilation dependencies).

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { loadManifestTopicsMap, loadUnifiedCard, parseFrontmatter } from './contracts.mjs'
import { scanWikiTree } from './wiki-tree.mjs'

export class FolioDb {
  constructor (dbPath) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    this.dbPath = dbPath
    this.db = new DatabaseSync(dbPath)
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec('PRAGMA foreign_keys = ON;')
    this._initSchema()
  }

  _initSchema () {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        capture_id TEXT UNIQUE,
        source_id TEXT NOT NULL,
        operation TEXT NOT NULL DEFAULT 'capture',
        kind TEXT NOT NULL,
        platform TEXT NOT NULL,
        url TEXT NOT NULL,
        title TEXT DEFAULT '',
        pin_topic TEXT DEFAULT '',
        capture_status TEXT NOT NULL DEFAULT 'queued',
        wiki_status TEXT NOT NULL DEFAULT 'pending',
        stage_message TEXT DEFAULT '',
        progress INTEGER DEFAULT 0,
        warnings_json TEXT DEFAULT '[]',
        payload_json TEXT NOT NULL,
        error_message TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_jobs_source ON jobs(source_id);

      CREATE TABLE IF NOT EXISTS app_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        schema_version INTEGER NOT NULL DEFAULT 1,
        revision INTEGER NOT NULL DEFAULT 1,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS reading_progress (
        doc_id TEXT PRIMARY KEY,
        doc_type TEXT NOT NULL,
        progress REAL DEFAULT 0,
        last_anchor TEXT DEFAULT '',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS docs (
        id TEXT PRIMARY KEY,
        doc_type TEXT NOT NULL,         -- 'wiki' | 'source'
        kind TEXT NOT NULL,             -- 'wiki' | 'video' | 'discussion' | 'thread' | 'article'
        platform TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL,
        author TEXT NOT NULL DEFAULT '',
        published TEXT NOT NULL DEFAULT '',
        duration TEXT NOT NULL DEFAULT '',
        tldr TEXT NOT NULL DEFAULT '',
        topics_json TEXT NOT NULL DEFAULT '[]',
        tags_json TEXT NOT NULL DEFAULT '[]',
        quality TEXT NOT NULL DEFAULT 'complete',
        body TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT ''
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
        id UNINDEXED,
        title,
        author,
        tldr,
        body,
        tokenize='trigram'
      );
    `)
    // Live migration for existing SQLite databases missing `jobs.operation`
    const cols = this.db.prepare('PRAGMA table_info(jobs)').all()
    if (!cols.some(c => c.name === 'operation')) {
      this.db.exec("ALTER TABLE jobs ADD COLUMN operation TEXT NOT NULL DEFAULT 'capture';")
    }
  }

  // ── Persistent Settings ──────────────────────────────────────────────────
  getSettingsRow () {
    return this.db.prepare('SELECT * FROM app_settings WHERE id = 1').get() || null
  }

  saveSettingsRow (valueObj, nextRevision) {
    const now = new Date().toISOString()
    this.db.prepare(`
      INSERT INTO app_settings (id, schema_version, revision, value_json, updated_at)
      VALUES (1, 1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        revision = excluded.revision,
        value_json = excluded.value_json,
        updated_at = excluded.updated_at
    `).run(Number(nextRevision) || 1, JSON.stringify(valueObj), now)
    return this.getSettingsRow()
  }

  // ── Jobs ──────────────────────────────────────────────────────────────────
  hasActiveJobForSource (sourceId) {
    const row = this.db.prepare(
      "SELECT id FROM jobs WHERE source_id = ? AND capture_status IN ('queued', 'fetching', 'extracting', 'summarizing', 'validating') LIMIT 1"
    ).get(sourceId)
    return Boolean(row)
  }

  createRegenerateJob ({ sourceId, kind, platform, url, title, options = {} }) {
    const now = new Date().toISOString()
    const id = `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
    const captureId = `regen:${sourceId}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`
    const payload = { sourceId, kind, platform, url, title, options }
    this.db.prepare(`
      INSERT INTO jobs (id, capture_id, source_id, operation, kind, platform, url, title, pin_topic, capture_status, wiki_status, stage_message, progress, warnings_json, payload_json, created_at, updated_at)
      VALUES (?, ?, ?, 'regenerate', ?, ?, ?, ?, '', 'queued', 'none', '已加入重新生成队列（复用本地证据）', 5, '[]', ?, ?, ?)
    `).run(id, captureId, sourceId, kind || 'article', platform || 'web', url || '', title || sourceId, JSON.stringify(payload), now, now)
    return this.getJob(id)
  }
  createOrGetJob (payload) {
    const existing = this.db.prepare('SELECT * FROM jobs WHERE capture_id = ?').get(payload.captureId)
    if (existing) return this._mapJob(existing)

    const now = new Date().toISOString()
    const id = `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
    this.db.prepare(`
      INSERT INTO jobs (id, capture_id, source_id, kind, platform, url, title, pin_topic, capture_status, wiki_status, stage_message, progress, warnings_json, payload_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', 'pending', '已加入采集队列', 5, ?, ?, ?, ?)
    `).run(
      id,
      payload.captureId,
      payload.sourceId,
      payload.kind,
      payload.platform,
      payload.canonicalUrl || payload.url,
      payload.metadata?.title || payload.url,
      payload.pinTopic || '',
      JSON.stringify(payload.coverage?.warnings || []),
      JSON.stringify(payload),
      now,
      now
    )
    return this.getJob(id)
  }

  getJob (id) {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id)
    return row ? this._mapJob(row) : null
  }

  listJobs (limit = 50) {
    return this.db.prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?').all(limit).map(r => this._mapJob(r))
  }

  deleteJob (id) {
    const res = this.db.prepare('DELETE FROM jobs WHERE id = ?').run(id)
    return (res.changes || 0) > 0
  }

  clearFailedJobs () {
    const res = this.db.prepare(`DELETE FROM jobs WHERE capture_status IN ('failed', 'needs_capture')`).run()
    return res.changes || 0
  }

  getNextQueuedJob () {
    const row = this.db.prepare(`SELECT * FROM jobs WHERE capture_status = 'queued' ORDER BY created_at ASC LIMIT 1`).get()
    return row ? this._mapJob(row) : null
  }

  recoverInterruptedJobs () {
    const now = new Date().toISOString()
    const res = this.db.prepare(`
      UPDATE jobs
      SET capture_status = 'queued', stage_message = '服务重启后自动恢复排队', updated_at = ?
      WHERE capture_status IN ('fetching', 'extracting', 'summarizing', 'validating')
    `).run(now)
    return res.changes || 0
  }

  updateJob (id, patch) {
    const fields = []
    const values = []
    const map = {
      title: 'title',
      captureStatus: 'capture_status',
      wikiStatus: 'wiki_status',
      stageMessage: 'stage_message',
      progress: 'progress',
      errorMessage: 'error_message'
    }
    for (const [k, col] of Object.entries(map)) {
      if (patch[k] !== undefined) {
        fields.push(`${col} = ?`)
        values.push(patch[k])
      }
    }
    if (patch.warnings !== undefined) {
      fields.push('warnings_json = ?')
      values.push(JSON.stringify(patch.warnings))
    }
    fields.push('updated_at = ?')
    values.push(new Date().toISOString())
    values.push(id)
    this.db.prepare(`UPDATE jobs SET ${fields.join(', ')} WHERE id = ?`).run(...values)
    return this.getJob(id)
  }

  _mapJob (r) {
    return {
      id: r.id,
      captureId: r.capture_id,
      sourceId: r.source_id,
      operation: r.operation || 'capture',
      kind: r.kind,
      platform: r.platform,
      url: r.url,
      title: r.title,
      pinTopic: r.pin_topic,
      captureStatus: r.capture_status,
      wikiStatus: r.wiki_status,
      stageMessage: r.stage_message,
      progress: r.progress,
      warnings: JSON.parse(r.warnings_json || '[]'),
      errorMessage: r.error_message,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      payload: JSON.parse(r.payload_json || '{}')
    }
  }

  // ── Reading Progress ─────────────────────────────────────────────────────
  saveProgress (docId, docType, progress, lastAnchor = '') {
    const now = new Date().toISOString()
    this.db.prepare(`
      INSERT INTO reading_progress (doc_id, doc_type, progress, last_anchor, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(doc_id) DO UPDATE SET
        progress = excluded.progress,
        last_anchor = excluded.last_anchor,
        updated_at = excluded.updated_at
    `).run(docId, docType, Number(progress) || 0, String(lastAnchor || ''), now)
  }

  getRecentProgress (limit = 5) {
    return this.db.prepare('SELECT * FROM reading_progress ORDER BY updated_at DESC LIMIT ?').all(limit)
  }

  // ── Index Rebuild & Hybrid Search (FTS5 trigram + CJK LIKE fallback) ─────
  upsertDoc (doc) {
    this.db.prepare(`
      INSERT INTO docs (id, doc_type, kind, platform, title, author, published, duration, tldr, topics_json, tags_json, quality, body, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        doc_type=excluded.doc_type, kind=excluded.kind, platform=excluded.platform,
        title=excluded.title, author=excluded.author, published=excluded.published,
        duration=excluded.duration, tldr=excluded.tldr, topics_json=excluded.topics_json,
        tags_json=excluded.tags_json, quality=excluded.quality, body=excluded.body,
        updated_at=excluded.updated_at
    `).run(
      doc.id, doc.docType, doc.kind, doc.platform || '', doc.title || doc.id,
      doc.author || '', doc.published || '', doc.duration || '', doc.tldr || '',
      JSON.stringify(doc.topics || []), JSON.stringify(doc.tags || []),
      doc.quality || 'complete', doc.body || '', doc.updatedAt || new Date().toISOString()
    )
    this.db.prepare('DELETE FROM docs_fts WHERE id = ?').run(doc.id)
    this.db.prepare('INSERT INTO docs_fts (id, title, author, tldr, body) VALUES (?, ?, ?, ?, ?)').run(
      doc.id, doc.title || '', doc.author || '', doc.tldr || '', doc.body || ''
    )
  }

  rebuildIndexFromWiki (wikiDir) {
    const t0 = Date.now()
    const { manifest, sourceToTopics } = loadManifestTopicsMap(wikiDir)

    this.db.exec('BEGIN TRANSACTION;')
    try {
      this.db.exec('DELETE FROM docs; DELETE FROM docs_fts;')

      // 1. Index all Wiki pages recursively (Filesystem-first directory tree!)
      const wikiScan = scanWikiTree(wikiDir)
      let wikiCount = 0
      for (const page of wikiScan.pages) {
        this.upsertDoc({
          id: `wiki:${page.path}`,
          docType: 'wiki',
          kind: 'wiki',
          platform: 'wiki',
          title: page.title,
          author: page.folder || 'Wiki',
          published: page.updatedAt || '',
          duration: '',
          tldr: page.description || page.excerpt || '',
          topics: [page.path],
          tags: page.tags || [],
          quality: 'complete',
          body: page.body,
          updatedAt: page.updatedAt || ''
        })
        wikiCount++
      }

      // 2. Index all Source cards (union of cards/*.json and sources/*.md)
      const ids = new Set()
      for (const sub of ['cards', 'sources']) {
        const dir = path.join(wikiDir, sub)
        if (!fs.existsSync(dir)) continue
        for (const f of fs.readdirSync(dir)) {
          if (sub === 'cards' && f.endsWith('.json')) ids.add(f.slice(0, -5))
          if (sub === 'sources' && f.endsWith('.md')) ids.add(f.slice(0, -3))
        }
      }

      let sourceCount = 0
      for (const id of [...ids].sort()) {
        const card = loadUnifiedCard(wikiDir, id, sourceToTopics)
        if (!card) continue
        const searchableTitle = card.originalTitle && card.originalTitle !== card.title
          ? `${card.title} (${card.originalTitle})`
          : card.title
        this.upsertDoc({
          id: card.id,
          docType: 'source',
          kind: card.kind,
          platform: card.platform,
          title: searchableTitle,
          author: card.author,
          published: card.published,
          duration: card.duration || '',
          tldr: card.tldr || card.verdict?.text || card.thesis?.text || card.thesis || '',
          topics: card.topics || [],
          tags: card.tags || [],
          quality: card.quality || 'complete',
          body: card.markdown || card.proseMarkdown || '',
          updatedAt: card.capturedAt || card.published || ''
        })
        sourceCount++
      }

      this.db.exec('COMMIT;')
      return { wikiCount, sourceCount, ms: Date.now() - t0 }
    } catch (err) {
      this.db.exec('ROLLBACK;')
      throw err
    }
  }

  search (rawQuery, { kind = '', topic = '', limit = 25 } = {}) {
    const q = String(rawQuery || '').trim()
    if (!q) return { topics: [], sources: [], hits: [] }

    const tokens = q.split(/\s+/).filter(Boolean)
    const useFts = tokens.every(t => t.length >= 3) && !/["*():]/.test(q)

    let rows = []
    if (useFts) {
      const ftsQuery = tokens.map(t => `"${t.replace(/"/g, '')}"`).join(' AND ')
      try {
        rows = this.db.prepare(`
          SELECT d.* FROM docs_fts f
          JOIN docs d ON d.id = f.id
          WHERE docs_fts MATCH ?
          LIMIT ?
        `).all(ftsQuery, limit * 2)
      } catch {
        rows = []
      }
    }

    if (rows.length === 0) {
      // Fast LIKE fallback for 1-2 char CJK terms (e.g. "笨区", "MoE", "社保")
      const whereParts = tokens.map(() => '(title LIKE ? OR author LIKE ? OR tldr LIKE ? OR body LIKE ?)')
      const params = []
      for (const t of tokens) {
        const pat = `%${t}%`
        params.push(pat, pat, pat, pat)
      }
      rows = this.db.prepare(`
        SELECT * FROM docs
        WHERE ${whereParts.join(' AND ')}
        ORDER BY doc_type DESC, published DESC
        LIMIT ?
      `).all(...params, limit * 2)
    }

    const filtered = rows.filter(r => {
      if (kind && r.doc_type === 'source' && r.kind !== kind) return false
      if (topic) {
        const ts = JSON.parse(r.topics_json || '[]')
        if (!ts.includes(topic)) return false
      }
      return true
    })

    const topics = []
    const sources = []
    const hits = []

    const needleLower = tokens[0].toLowerCase()
    for (const r of filtered) {
      const snippetInfo = extractSnippetWithAnchor(r.body, needleLower)
      if (r.doc_type === 'wiki') {
        topics.push({
          slug: r.id.replace(/^wiki:/, ''),
          title: r.title,
          tldr: r.tldr,
          snippet: snippetInfo.snippet
        })
      } else {
        const item = {
          id: r.id,
          kind: r.kind,
          platform: r.platform,
          title: r.title,
          author: r.author,
          published: r.published,
          duration: r.duration,
          tldr: r.tldr,
          topics: JSON.parse(r.topics_json || '[]'),
          quality: r.quality
        }
        sources.push(item)
        if (snippetInfo.snippet) {
          hits.push({
            id: r.id,
            kind: r.kind,
            title: r.title,
            author: r.author,
            snippet: snippetInfo.snippet,
            timestampSec: snippetInfo.timestampSec
          })
        }
      }
    }

    return {
      topics: topics.slice(0, 6),
      sources: sources.slice(0, limit),
      hits: hits.slice(0, 8)
    }
  }
}

function extractSnippetWithAnchor (body, needleLower) {
  if (!body || !needleLower) return { snippet: '', timestampSec: null }
  const lower = body.toLowerCase()
  const idx = lower.indexOf(needleLower)
  if (idx === -1) return { snippet: '', timestampSec: null }
  const start = Math.max(0, idx - 45)
  const end = Math.min(body.length, idx + 85)
  const rawSlice = body.slice(start, end).replace(/\s+/g, ' ').trim()

  // Search nearby for a [MM:SS] timestamp anchor
  const windowText = body.slice(Math.max(0, idx - 260), Math.min(body.length, idx + 160))
  const tsMatch = windowText.match(/\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]/)
  let timestampSec = null
  if (tsMatch) {
    timestampSec = tsMatch[3] !== undefined
      ? Number(tsMatch[1]) * 3600 + Number(tsMatch[2]) * 60 + Number(tsMatch[3])
      : Number(tsMatch[1]) * 60 + Number(tsMatch[2])
  }
  return {
    snippet: (start > 0 ? '…' : '') + rawSlice.replace(/\[(\d{1,2}:\d{2})\]\(https?:\/\/[^)]+\)/g, '[$1]') + (end < body.length ? '…' : ''),
    timestampSec
  }
}
