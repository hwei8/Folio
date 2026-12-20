import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer, judgeBatchWithLlm, resolveLlmConfig } from './server.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const COMPONENT_PATH = path.join(__dirname, 'component', 'bili-denoiser.js')

// 模拟 Bilibili-Evolved src/core/external-input/load-feature-code.ts 沙箱
function simulateBilibiliEvolvedLoad (code) {
  const injection = new Map([
    [Symbol.unscopables, undefined],
    ['exports', {}],
    ['coreApis', { componentApis: { define: { defineComponentMetadata: m => m } } }],
    ['componentsTags', { utils: { name: 'utils' }, feeds: { name: 'feeds' } }]
  ])
  const codeKey = 'BILIBILI_EVOLVED_LOAD_FEATURE_CODE_CODE_KEY__'
  injection.set(codeKey, code)
  const sandbox = new Proxy(Object.create(null), {
    has: () => true,
    get: (_, p) => (injection.has(p) ? injection.get(p) : globalThis[p]),
    set: (_, p, v) => !injection.has(p) && ((globalThis[p] = v), true)
  })
  const fn = Function('window', `with (window) { return eval(${codeKey}) }`).bind(undefined, sandbox)
  const returned = fn()
  const exportsValues = Object.values(injection.get('exports'))
  return exportsValues.length > 0 ? exportsValues[0] : returned
}

test('component loads cleanly inside Bilibili-Evolved loadFeatureCode sandbox', () => {
  const code = fs.readFileSync(COMPONENT_PATH, 'utf8')
  const comp = simulateBilibiliEvolvedLoad(code)
  assert.equal(comp.name, 'biliFeedDenoiser')
  assert.equal(comp.displayName, 'B站信息流降噪')
  assert.equal(typeof comp.entry, 'function')
  assert.equal(typeof comp.unload, 'function')
  assert.equal(typeof comp.reload, 'function')
  assert.ok(Array.isArray(comp.urlInclude) && comp.urlInclude.length === 4)
  assert.equal(comp.options.staleDays.defaultValue, 30)
  assert.equal(comp.options.ancientDays.defaultValue, 365)
  assert.equal(comp.options.filterMode.defaultValue, 'dim')
})

test('server endpoints: /health, /bili-denoiser.js, /api/filter-cards, /api/feedback', async () => {
  let judgeCalls = 0
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bili-denoiser-test-'))
  const server = createServer({
    cacheFile: path.join(tmpDir, 'cache.json'),
    logFile: path.join(tmpDir, 'log.jsonl'),
    judgeFn: async cards => {
      judgeCalls++
      return {
        verdicts: cards.map(c => ({
          bvid: c.bvid,
          action: /震惊|暴涨/.test(c.title) ? 'hide' : 'keep',
          tag: /震惊|暴涨/.test(c.title) ? '标题党' : '干货',
          reason: /震惊|暴涨/.test(c.title) ? '夸张标题无事实' : '有实测内容'
        })),
        usage: { total_tokens: 100 }
      }
    }
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const base = `http://127.0.0.1:${port}`

  try {
    const h = await fetch(`${base}/health`).then(r => r.json())
    assert.equal(h.ok, true)

    const js = await fetch(`${base}/bili-denoiser.js`).then(r => r.text())
    assert.match(js, /biliFeedDenoiser/)

    const b1 = 'BV1TestClickbait001'
    const b2 = 'BV1TestGoodTech002'
    const f1 = await fetch(`${base}/api/filter-cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        forceRefresh: true,
        cards: [
          { bvid: b1, title: '震惊！明天A股即将史诗级暴涨100倍，赶紧看！', author: '股神大师' },
          { bvid: b2, title: '手写一个 SQLite B-Tree 索引：从零到性能基准测试', author: '硬核工程师' }
        ]
      })
    }).then(r => r.json())

    assert.equal(f1.fromLlm, 2)
    assert.equal(f1.verdicts[b1].action, 'hide')
    assert.equal(f1.verdicts[b2].action, 'keep')
    assert.equal(judgeCalls, 1)

    // 二次查询命中缓存，不再调 LLM
    const f2 = await fetch(`${base}/api/filter-cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cards: [{ bvid: b1, title: '震惊！明天A股即将史诗级暴涨100倍，赶紧看！', author: '股神大师' }]
      })
    }).then(r => r.json())
    assert.equal(f2.fromCache, 1)
    assert.equal(f2.fromLlm, 0)
    assert.equal(judgeCalls, 1)

    // 用户标记误判保留
    const fb = await fetch(`${base}/api/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bvid: b1, title: 'test', action: 'keep' })
    }).then(r => r.json())
    assert.equal(fb.ok, true)
    assert.equal(fb.verdict.action, 'keep')
    assert.equal(fb.verdict.source, 'user')
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('live LLM smoke test (runs when API key is configured)', async t => {
  const llm = resolveLlmConfig()
  if (!llm.apiKey) {
    t.skip('No LLM API key configured')
    return
  }
  const { verdicts } = await judgeBatchWithLlm([
    { bvid: 'BV1LiveScam', title: '内部绝密！主力明天必拉涨停的3只妖股，速看别删！', author: '涨停秘籍', dateText: '2小时前', ageDays: 0 },
    { bvid: 'BV1LiveOld', title: '突发！美联储刚刚宣布加息75个基点！全球崩盘！', author: '财经搬运', dateText: '2022-06-16', ageDays: 1640 },
    { bvid: 'BV1LiveTech', title: '【万字实测】对比 4 款开源本地大模型在 RTX 4090 上的吞吐与量化损失', author: '极客实验室', dateText: '1天前', ageDays: 1 }
  ])
  assert.equal(verdicts.length, 3)
  assert.notEqual(verdicts[0].action, 'keep', `Expected scam to be filtered, got ${JSON.stringify(verdicts[0])}`)
  assert.notEqual(verdicts[1].action, 'keep', `Expected 4-year-old fake breaking news to be filtered, got ${JSON.stringify(verdicts[1])}`)
  assert.equal(verdicts[2].action, 'keep', `Expected solid benchmark to be kept, got ${JSON.stringify(verdicts[2])}`)
})
