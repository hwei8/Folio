import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deriveSourceId, normalizeCapturePayload, renderCardToMarkdown } from './contracts.mjs'
import { parseYouTubeCaptionText, sortBilibiliStreamUrls } from './media.mjs'
import { checkEvidenceReadiness, summarizeEvidenceBundle } from './summarizer.mjs'
import { buildLanguageContract, validateCardLanguage } from './language.mjs'
import { SettingsService } from './settings.mjs'
import { FolioDb } from './db.mjs'
import { createFolioServer } from './index.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const REAL_WIKI_DIR = path.join(ROOT_DIR, 'my-wiki')

test('contracts: canonical sourceId across Bilibili (single & multi-P), YouTube, Reddit, X, Web', () => {
  assert.equal(deriveSourceId({ url: 'https://www.bilibili.com/video/BV1Zk9FBwELs/?spm_id_from=333' }), 'bilibili-BV1Zk9FBwELs')
  assert.equal(
    deriveSourceId({ url: 'https://www.bilibili.com/video/BV1Zk9FBwELs/?p=2', video: { part: { index: 2, cid: '998877' } } }),
    'bilibili-BV1Zk9FBwELs-cid998877'
  )
  assert.equal(deriveSourceId({ url: 'https://youtu.be/I82j7AzMU80?si=abc' }), 'youtube-I82j7AzMU80')
  assert.equal(deriveSourceId({ url: 'https://www.reddit.com/r/LocalLLaMA/comments/1abcde/some_title/' }), 'reddit-1abcde')
  assert.equal(deriveSourceId({ url: 'https://x.com/karpathy/status/1891234567890' }), 'x-1891234567890')
  assert.ok(deriveSourceId({ url: 'https://stratechery.com/2026/harness/?utm_source=x' }).startsWith('web-'))
})

test('anti-hallucination evidence gate blocks empty transcript and thin paywall', () => {
  const emptyVideo = checkEvidenceReadiness({ kind: 'video', transcriptSegments: [], frames: [] })
  assert.equal(emptyVideo.ready, false)
  assert.equal(emptyVideo.status, 'needs_capture')

  const paywall = checkEvidenceReadiness({ kind: 'article', blocks: [{ id: 'P001', type: 'paragraph', text: 'Subscribe to read more.' }] })
  assert.equal(paywall.ready, false)
  assert.equal(paywall.status, 'needs_capture')

  const partialArticle = checkEvidenceReadiness({ kind: 'article', blocks: [{ id: 'P001', type: 'paragraph', text: 'A'.repeat(400) }] })
  assert.equal(partialArticle.ready, true)
  assert.equal(partialArticle.quality, 'partial')
})

test('live Folio HTTP server against real 148-source my-wiki: health, topics, sources, hybrid CJK/FTS5 search, dedupe capture, SPA', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-test-data-'))
  const { server, worker } = createFolioServer({
    wikiDir: REAL_WIKI_DIR,
    dataDir: tmpData,
    skipWikiCompile: true,
    skipGit: true
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const base = `http://127.0.0.1:${port}`

  try {
    const health = await fetch(`${base}/api/v1/health`).then(r => r.json())
    assert.equal(health.ok, true)
    assert.ok(health.topics >= 4, `Expected >=4 top-level wiki domains, got ${health.topics}`)
    assert.ok(health.sources >= 140, `Expected >=140 sources, got ${health.sources}`)

    const treeRes = await fetch(`${base}/api/v1/wiki/tree`).then(r => r.json())
    assert.ok(treeRes.totalPages >= 9, `Expected >=9 wiki pages, got ${treeRes.totalPages}`)

    const harness = await fetch(`${base}/api/v1/wiki/page?path=ai-agents/harness-engineering`).then(r => r.json())
    assert.equal(harness.page.path, 'ai-agents/harness-engineering')
    assert.ok(harness.page.refs.length >= 8)
    assert.ok(harness.page.backlinks.some(b => b.fromPath === 'ai-agents/_index'))
    assert.ok(harness.page.body.includes('30 秒结论卡'))

    const srcRes = await fetch(`${base}/api/v1/sources/bilibili-BV1Zk9FBwELs`).then(r => r.json())
    assert.equal(srcRes.source.id, 'bilibili-BV1Zk9FBwELs')
    assert.ok(srcRes.source.timeline.length > 5)

    // 2-char CJK search ("笨区") via LIKE fallback
    const cjkSearch = await fetch(`${base}/api/v1/search?q=${encodeURIComponent('笨区')}`).then(r => r.json())
    assert.ok(cjkSearch.topics.some(t => t.slug === 'ai-agents/harness-engineering'))
    assert.ok(cjkSearch.sources.length >= 1)

    // FTS5 trigram search ("KV Cache")
    const ftsSearch = await fetch(`${base}/api/v1/search?q=${encodeURIComponent('KV Cache')}`).then(r => r.json())
    assert.ok(ftsSearch.topics.some(t => t.slug === 'llm-fundamentals/architecture-and-training'))

    // Duplicate capture detection on existing Bilibili video
    const dupCap = await fetch(`${base}/api/v1/captures`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.bilibili.com/video/BV1Zk9FBwELs/' })
    }).then(r => r.json())
    assert.equal(dupCap.alreadyExists, true)
    assert.equal(dupCap.sourceId, 'bilibili-BV1Zk9FBwELs')

    // Built React SPA served at /
    const spaResp = await fetch(`${base}/`)
    assert.equal(spaResp.status, 200)
    const html = await spaResp.text()
    assert.ok(html.includes('Folio'))
  } finally {
    worker.stop()
    await new Promise(resolve => server.close(resolve))
    fs.rmSync(tmpData, { recursive: true, force: true })
  }
})

test('live 1M summarizer smoke test: Reddit discussion card with code-calculated stance weights & deterministic Markdown export', async () => {
  const payload = normalizeCapturePayload({
    url: 'https://www.reddit.com/r/LocalLLaMA/comments/test99/is_harness_overhyped/',
    kind: 'discussion',
    platform: 'reddit',
    metadata: {
      title: 'Is Harness Engineering just a rebrand of standard software engineering?',
      subreddit: 'r/LocalLLaMA',
      score: 640,
      commentCount: 4,
      publishedAt: '2026-05-15'
    },
    posts: [
      { id: 'OP', role: 'main', author: 'curious_eng', score: 640, text: 'Everyone keeps talking about Harness Engineering in 2026. Is this actually new or just retries + unit tests rebranded?' },
      { id: 'C001', role: 'reply', parentId: 'OP', author: 'infra_vet', score: 420, text: 'The patterns like state machines and retries are old, but wiring deterministic browser/linter error feedback directly back into a probabilistic LLM loop so it self-heals is genuinely new.' },
      { id: 'C002', role: 'reply', parentId: 'OP', author: 'minimalist_dev', score: 190, text: 'Counterpoint: every 6 months new models absorb half our harness code. Heavy harnesses become technical debt fast—keep them thin and deletable.' },
      { id: 'C003', role: 'reply', parentId: 'C001', author: 'pragmatic_ops', score: 110, text: 'Practical tip: cap AGENTS.md under 200 lines and run a fresh context reset instead of compacting when the window passes 50%.' }
    ]
  })

  const res = await summarizeEvidenceBundle({
    sourceId: payload.sourceId,
    kind: payload.kind,
    platform: payload.platform,
    url: payload.url,
    canonicalUrl: payload.canonicalUrl,
    capturedAt: payload.capturedAt,
    metadata: payload.metadata,
    posts: payload.posts,
    coverage: payload.coverage
  })

  assert.equal(res.ok, true)
  assert.equal(res.card.kind, 'discussion')
  assert.ok(res.card.stances.length >= 2)
  const weightSum = res.card.stances.reduce((acc, s) => acc + (s.weightPct || 0), 0)
  assert.ok(weightSum >= 98 && weightSum <= 102, `Expected stance weights to sum ~100%, got ${weightSum}`)
  assert.ok(res.card.strongest_counter?.why?.length > 10)

  const md = renderCardToMarkdown(res.card)
  assert.ok(md.includes('kind: "discussion"'))
  assert.ok(md.includes('最强反方'))
})

test('sortBilibiliStreamUrls prioritizes standard upos/akamai mirrors ahead of PCDN mcdn hosts', () => {
  const sorted = sortBilibiliStreamUrls([
    'https://xy123.mcdn.bilivideo.cn:4483/upgcxcode/a.m4s',
    'https://cn-gd-pcdn.szbdyd.com/upgcxcode/a.m4s',
    'https://upos-sz-mirrorcosov.bilivideo.com/upgcxcode/a.m4s',
    'https://upos-hz-mirrorakam.akamaized.net/upgcxcode/a.m4s'
  ])
  assert.ok(sorted[0].includes('upos-'))
  assert.ok(sorted[1].includes('upos-'))
  assert.ok(sorted[2].includes('mcdn') || sorted[2].includes('szbdyd'))
  assert.ok(sorted[3].includes('mcdn') || sorted[3].includes('szbdyd'))
})

test('parseYouTubeCaptionText parses both timedtext format=3 XML and JSON3 captions cleanly', () => {
  const xml = '<?xml version="1.0" encoding="utf-8" ?><timedtext format="3"><body><p t="1200" d="3500"><s>Hello </s><s>SWE-agent &amp; Claude Code</s></p><p t="5000" d="2000">It&#39;s live</p></body></timedtext>'
  const segsXml = parseYouTubeCaptionText(xml)
  assert.equal(segsXml.length, 2)
  assert.equal(segsXml[0].startMs, 1200)
  assert.equal(segsXml[0].text, 'Hello SWE-agent & Claude Code')
  assert.equal(segsXml[1].text, "It's live")

  const json3 = JSON.stringify({ events: [{ tStartMs: 2500, dDurationMs: 1500, segs: [{ utf8: 'Benchmark ' }, { utf8: 'chart' }] }] })
  const segsJson = parseYouTubeCaptionText(json3)
  assert.equal(segsJson.length, 1)
  assert.equal(segsJson[0].text, 'Benchmark chart')
})

test('Library sort modes (default newest with unknown at bottom) and DELETE /api/v1/sources/:id cleanup', async () => {
  const tmpWiki = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-wiki-del-'))
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-data-del-'))
  fs.mkdirSync(path.join(tmpWiki, 'cards'), { recursive: true })
  fs.mkdirSync(path.join(tmpWiki, 'sources'), { recursive: true })
  fs.mkdirSync(path.join(tmpWiki, 'assets', 'src-mid'), { recursive: true })
  fs.writeFileSync(path.join(tmpWiki, 'wiki-manifest.json'), JSON.stringify({
    schemaVersion: 3,
    topics: [{ slug: 'TestTopic', title: 'TestTopic', sourceIds: ['src-mid'], unadoptedSources: [], excludedSourceIds: [] }]
  }))
  const mkCard = (id, published, capturedAt, title) => {
    fs.writeFileSync(path.join(tmpWiki, 'cards', `${id}.json`), JSON.stringify({ id, kind: 'video', platform: 'bilibili', title, author: 'A', published, capturedAt, url: 'https://example.com', quality: 'complete' }))
    fs.writeFileSync(path.join(tmpWiki, 'sources', `${id}.md`), `# ${title}\n`)
  }
  mkCard('src-old', '2024-01-01', '2026-01-01T00:00:00Z', 'Alpha Old')
  mkCard('src-mid', '2026-05-10', '2026-05-12T00:00:00Z', 'Gamma Mid')
  mkCard('src-new', '2026-12-23', '2026-12-23T00:00:00Z', 'Beta New')
  mkCard('src-unk', 'unknown', '2026-12-24T00:00:00Z', 'Delta Unknown')
  fs.writeFileSync(path.join(tmpWiki, 'assets', 'src-mid', 'F0001.webp'), 'fake')

  const { server, worker } = createFolioServer({ wikiDir: tmpWiki, dataDir: tmpData, skipWikiCompile: true, skipGit: true })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const newest = await fetch(`${base}/api/v1/sources`).then(r => r.json())
    assert.deepEqual(newest.items.map(i => i.id), ['src-new', 'src-mid', 'src-old', 'src-unk'])

    const oldest = await fetch(`${base}/api/v1/sources?sort=oldest`).then(r => r.json())
    assert.deepEqual(oldest.items.map(i => i.id), ['src-old', 'src-mid', 'src-new', 'src-unk'])

    const captured = await fetch(`${base}/api/v1/sources?sort=captured`).then(r => r.json())
    assert.equal(captured.items[0].id, 'src-unk')

    const del = await fetch(`${base}/api/v1/sources/src-mid`, { method: 'DELETE' }).then(r => r.json())
    assert.equal(del.ok, true)
    assert.equal(fs.existsSync(path.join(tmpWiki, 'cards', 'src-mid.json')), false)
    assert.equal(fs.existsSync(path.join(tmpWiki, 'assets', 'src-mid')), false)
    const manifestAfter = JSON.parse(fs.readFileSync(path.join(tmpWiki, 'wiki-manifest.json'), 'utf8'))
    assert.deepEqual(manifestAfter.topics[0].sourceIds, [])
  } finally {
    worker.stop()
    await new Promise(resolve => server.close(resolve))
    fs.rmSync(tmpWiki, { recursive: true, force: true })
    fs.rmSync(tmpData, { recursive: true, force: true })
  }
})

test('Filesystem-first Wiki tree, nested page CRUD, [[wikilinks]] + automatic Backlinks, and Tag filtering', async () => {
  const tmpWiki = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-wiki-tree-'))
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-data-tree-'))
  fs.mkdirSync(path.join(tmpWiki, 'cards'), { recursive: true })
  fs.mkdirSync(path.join(tmpWiki, 'sources'), { recursive: true })
  fs.mkdirSync(path.join(tmpWiki, 'wiki', 'ai-agents'), { recursive: true })

  fs.writeFileSync(path.join(tmpWiki, 'cards', 'youtube-abc.json'), JSON.stringify({
    id: 'youtube-abc', kind: 'video', platform: 'youtube', title: 'Agent Lecture',
    author: 'Prof', published: '2026-12-01', url: 'https://youtube.com/watch?v=abc', quality: 'complete',
    tags: ['AI-Agent', 'SWE-bench']
  }))
  fs.writeFileSync(path.join(tmpWiki, 'sources', 'youtube-abc.md'), '# Agent Lecture\n')
  fs.writeFileSync(path.join(tmpWiki, 'wiki', 'ai-agents', '_index.md'), '---\ntitle: "AI Agents"\norder: 1\n---\n\n# AI Agents\n\nSee [[ai-agents/harness|Harness]].\n')
  fs.writeFileSync(path.join(tmpWiki, 'wiki', 'ai-agents', 'harness.md'), '---\ntitle: "Harness"\n---\n\n# Harness\n\nCore notes.\n')

  const { server, worker } = createFolioServer({ wikiDir: tmpWiki, dataDir: tmpData, skipWikiCompile: true, skipGit: true })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    // 1. Create a 3-level nested page linking back to harness & source card
    const created = await fetch(`${base}/api/v1/wiki/page`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: 'ai-agents/tools/claude-code',
        title: 'Claude Code',
        tags: ['AI-Agent'],
        content: 'Relates to [[ai-agents/harness|Harness]] and [[sources/youtube-abc|Agent Lecture]].'
      })
    }).then(r => r.json())
    assert.equal(created.ok, true)

    // 2. Tree reflects 3 levels cleanly
    const treeResp = await fetch(`${base}/api/v1/wiki/tree`).then(r => r.json())
    assert.equal(treeResp.totalPages, 3)
    assert.equal(treeResp.tree[0].type, 'folder')
    assert.equal(treeResp.tree[0].title, 'AI Agents')

    // 3. Backlinks on harness include BOTH _index and nested claude-code!
    const harnessPage = await fetch(`${base}/api/v1/wiki/page?path=ai-agents/harness`).then(r => r.json())
    assert.equal(harnessPage.page.backlinks.length, 2)
    assert.ok(harnessPage.page.backlinks.some(b => b.fromPath === 'ai-agents/tools/claude-code'))

    // 4. Nested page resolves source card ref cleanly
    const ccPage = await fetch(`${base}/api/v1/wiki/page?path=ai-agents/tools/claude-code`).then(r => r.json())
    assert.equal(ccPage.page.refs.length, 1)
    assert.equal(ccPage.page.refs[0].id, 'youtube-abc')

    // 5. Tag filter on sources works & tag update persists
    const tagged = await fetch(`${base}/api/v1/sources?tag=SWE-bench`).then(r => r.json())
    assert.equal(tagged.items.length, 1)
    assert.equal(tagged.items[0].id, 'youtube-abc')
    assert.ok(tagged.tags.some(t => t.name === 'AI-Agent' && t.count === 1))

    // 6. Delete nested page prunes empty tools/ dir
    const del = await fetch(`${base}/api/v1/wiki/page?path=ai-agents/tools/claude-code`, { method: 'DELETE' }).then(r => r.json())
    assert.equal(del.ok, true)
    assert.equal(fs.existsSync(path.join(tmpWiki, 'wiki', 'ai-agents', 'tools')), false)
  } finally {
    worker.stop()
    await new Promise(resolve => server.close(resolve))
    fs.rmSync(tmpWiki, { recursive: true, force: true })
    fs.rmSync(tmpData, { recursive: true, force: true })
  }
})

test('language guard detects Japanese kana leak, preserves inline code prompts/verbatim quotes, and checks English mode', () => {
  // 1. Japanese leakage in zh-CN mode MUST fail
  const badJapaneseCard = {
    kind: 'article',
    title: '【完全版】AIイラストで使える構図プロンプト大全',
    tldr: 'この記事はキャラクターの向きやカメラアングルを指定するプロンプトを網羅しています。',
    sections: [
      { heading: '基本のカメラワーク', prose: '後ろ姿を生成するには `(from behind:1.3)` を追加して、ADetailerをオフにします。' }
    ]
  }
  const failZh = validateCardLanguage(badJapaneseCard, 'zh-CN', { translateTitle: true })
  assert.equal(failZh.ok, false)
  assert.ok(failZh.offendingFields.some(f => f.path === 'title'))
  assert.ok(failZh.offendingFields.some(f => f.path === 'sections.0.prose'))

  // 2. Properly translated zh-CN card with Japanese originalTitle, Japanese verbatim quote, and English SD prompt literals MUST pass
  const goodZhCard = {
    kind: 'article',
    title: '【完全版】AI 绘画构图与视角提示词大全',
    originalTitle: '【完全版】AIイラストで使える構図プロンプト大全',
    tldr: '系统整理控制角色朝向与镜头视角的 Stable Diffusion 提示词，并给出权重调节与 ADetailer 避坑方法。',
    sections: [
      {
        heading: '背面视角与权重技巧',
        prose: '生成人物背面时，在正向提示词中加入 `(from behind:1.3), (facing away:1.2), back`，并关闭 ADetailer 以防模型强行把脸扭回镜头。'
      }
    ],
    quotes: [
      {
        text: '「(from behind:1.3),(facing away:1.2),back」を足してADetailerを切るのがコツです。',
        translation: '诀窍是加入 `(from behind:1.3), (facing away:1.2), back` 并关闭 ADetailer。'
      }
    ]
  }
  const passZh = validateCardLanguage(goodZhCard, 'zh-CN', { translateTitle: true })
  assert.equal(passZh.ok, true, `Unexpected offending fields: ${JSON.stringify(passZh.offendingFields)}`)

  // 3. Chinese prose in English mode MUST fail
  const failEn = validateCardLanguage(goodZhCard, 'en', { translateTitle: true })
  assert.equal(failEn.ok, false)

  // 4. source mode allows original language
  const passSource = validateCardLanguage(badJapaneseCard, 'source', { translateTitle: true })
  assert.equal(passSource.ok, true)

  // 5. Dynamic glossary matching only injects terms present in source text
  const contract = buildLanguageContract({
    language: 'zh-CN',
    translateTitle: true,
    glossary: [
      { term: 'ADetailer', translation: 'ADetailer（面部修复插件）' },
      { term: 'UnrelatedTerm', translation: '不应注入' }
    ],
    sourceText: 'ADetailerをオフにする'
  })
  assert.ok(contract.systemRules.includes('ADetailer'))
  assert.ok(!contract.systemRules.includes('UnrelatedTerm'))
})

test('SettingsService persistence, env-lock precedence, validation, no secret leakage, and regenerate endpoint gates', async () => {
  const tmpWiki = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-settings-wiki-'))
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-settings-data-'))
  fs.mkdirSync(path.join(tmpWiki, 'cards'), { recursive: true })
  fs.mkdirSync(path.join(tmpWiki, 'sources'), { recursive: true })
  fs.mkdirSync(path.join(tmpWiki, 'evidence'), { recursive: true })

  // Card A has NO evidence file; Card B HAS evidence file
  fs.writeFileSync(path.join(tmpWiki, 'cards', 'no-ev.json'), JSON.stringify({
    id: 'no-ev', schemaVersion: 2, kind: 'article', platform: 'web', title: 'No Ev', author: 'A', published: '2026-01-01', url: 'https://example.com/1', quality: 'complete', tags: ['AI']
  }))
  fs.writeFileSync(path.join(tmpWiki, 'cards', 'has-ev.json'), JSON.stringify({
    id: 'has-ev', schemaVersion: 2, kind: 'article', platform: 'web', title: 'Has Ev', author: 'A', published: '2026-01-01', url: 'https://example.com/2', quality: 'complete', tags: ['AI']
  }))
  fs.writeFileSync(path.join(tmpWiki, 'evidence', 'has-ev.json'), JSON.stringify({
    sourceId: 'has-ev', kind: 'article', platform: 'web', url: 'https://example.com/2', blocks: [{ id: 'P001', type: 'paragraph', text: 'A'.repeat(200) }]
  }))

  // Env lock test directly on SettingsService
  const envDb = new FolioDb(path.join(tmpData, 'env-test.sqlite'))
  const lockedSvc = new SettingsService(envDb, { OPENCODE_MODEL: 'opencode-go/locked-model', OPENROUTER_API_KEY: 'sk-or-secret-never-leak' })
  const pubState = await lockedSvc.getPublicState()
  assert.equal(pubState.settings.llm.opencodeModel, 'opencode-go/locked-model')
  assert.equal(pubState.lockedFields['llm.opencodeModel'], 'OPENCODE_MODEL')
  assert.equal(pubState.credentials.openrouterConfigured, true)
  assert.ok(!JSON.stringify(pubState).includes('sk-or-secret-never-leak'), 'Raw secret MUST NEVER appear in settings response')

  // HTTP server tests for /api/v1/settings and /api/v1/sources/:id/regenerate
  const { server, worker } = createFolioServer({ wikiDir: tmpWiki, dataDir: tmpData, skipWikiCompile: true, skipGit: true })
  worker.stop() // Prevent background worker from running real LLM during this unit test
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const initial = await fetch(`${base}/api/v1/settings`).then(r => r.json())
    assert.equal(initial.settings.output.language, 'zh-CN')

    const patched = await fetch(`${base}/api/v1/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        revision: initial.revision,
        settings: {
          output: { language: 'en', glossary: [{ term: 'Harness', translation: 'Execution Harness' }] },
          llm: { allowPaidFallback: false }
        }
      })
    }).then(r => r.json())
    assert.equal(patched.settings.output.language, 'en')
    assert.equal(patched.settings.llm.allowPaidFallback, false)
    assert.equal(patched.revision, initial.revision + 1)

    // Invalid payload returns 422
    const badRes = await fetch(`${base}/api/v1/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: { output: { language: 'klingon' } } })
    })
    assert.equal(badRes.status, 422)

    // Source detail includes hasEvidence boolean
    const sNoEv = await fetch(`${base}/api/v1/sources/no-ev`).then(r => r.json())
    assert.equal(sNoEv.source.hasEvidence, false)
    const sHasEv = await fetch(`${base}/api/v1/sources/has-ev`).then(r => r.json())
    assert.equal(sHasEv.source.hasEvidence, true)

    // Regenerate returns 422 when evidence missing
    const regenMissing = await fetch(`${base}/api/v1/sources/no-ev/regenerate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    assert.equal(regenMissing.status, 422)

    // Regenerate returns 202 when evidence exists, and 409 on immediate duplicate while active
    const regenOk = await fetch(`${base}/api/v1/sources/has-ev/regenerate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    assert.equal(regenOk.status, 202)
    const regenDup = await fetch(`${base}/api/v1/sources/has-ev/regenerate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    assert.equal(regenDup.status, 409)
  } finally {
    worker.stop()
    await new Promise(resolve => server.close(resolve))
    fs.rmSync(tmpWiki, { recursive: true, force: true })
    fs.rmSync(tmpData, { recursive: true, force: true })
  }
})
