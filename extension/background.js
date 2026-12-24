// Folio Chrome MV3 Background Service Worker
// Handles right-click context menus (with synced Wiki topics), Alt+Shift+S silent hotkey,
// in-page adapter injection, and POST /api/v1/captures.

const DEFAULT_SERVER = 'http://127.0.0.1:3790'

function normalizeBase (u) {
  return String(u || DEFAULT_SERVER).trim().replace(/\/+$/, '')
}

async function getConfig () {
  const { serverUrl, apiToken } = await chrome.storage.sync.get(['serverUrl', 'apiToken'])
  return { serverUrl: normalizeBase(serverUrl), apiToken: String(apiToken || '').trim() }
}

async function fetchTopics () {
  try {
    const { serverUrl, apiToken } = await getConfig()
    const headers = apiToken ? { Authorization: `Bearer ${apiToken}` } : {}
    const res = await fetch(`${serverUrl}/api/v1/topics`, { headers })
    if (!res.ok) return []
    const data = await res.json()
    return Array.isArray(data.topics) ? data.topics : []
  } catch {
    return []
  }
}

async function rebuildContextMenus () {
  await chrome.contextMenus.removeAll()
  chrome.contextMenus.create({ id: 'folio-save', title: '保存到 Folio 知识库', contexts: ['page'] })
  chrome.contextMenus.create({ id: 'folio-save-link', title: '保存此链接到 Folio', contexts: ['link'] })
  chrome.contextMenus.create({ id: 'folio-save-to', title: '保存并归入专题', contexts: ['page'] })

  const topics = await fetchTopics()
  for (const t of topics) {
    chrome.contextMenus.create({
      id: `folio-topic:${t.slug}`,
      parentId: 'folio-save-to',
      title: t.title,
      contexts: ['page']
    })
  }
}

function setBadge (text, color) {
  chrome.action.setBadgeText({ text })
  if (color) chrome.action.setBadgeBackgroundColor({ color })
}

async function captureTab (tab, pinTopic = '') {
  const { serverUrl, apiToken } = await getConfig()
  setBadge('…', '#2F55A4')

  let payload
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['content.js']
    })
    payload = results?.[0]?.result
  } catch {
    payload = { url: tab.url, metadata: { title: tab.title || '' } }
  }

  if (!payload || !payload.url) {
    payload = { url: tab.url, metadata: { title: tab.title || '' } }
  }
  // If page CORS blocked subtitle JSON fetch on *.hdslb.com, fetch it cleanly from the extension service worker
  if (payload._pendingSubtitleUrl) {
    try {
      const sResp = await fetch(payload._pendingSubtitleUrl)
      const sJson = await sResp.json()
      const segments = (sJson.body || []).map((item, idx) => ({
        id: `T${String(idx + 1).padStart(4, '0')}`,
        startMs: Math.round((Number(item.from) || 0) * 1000),
        endMs: Math.round((Number(item.to) || 0) * 1000),
        text: String(item.content || '').replace(/\s+/g, ' ').trim()
      })).filter(s => s.text)
      if (segments.length > 0) {
        payload.video = payload.video || {}
        payload.video.transcript = { language: 'zh', origin: payload._subtitleOrigin || 'automatic', segments }
        payload.coverage = { ...(payload.coverage || {}), transcript: 'complete' }
      }
    } catch {}
    delete payload._pendingSubtitleUrl
    delete payload._subtitleOrigin
  }
  if (pinTopic) payload.pinTopic = pinTopic

  const headers = { 'Content-Type': 'application/json' }
  if (apiToken) headers.Authorization = `Bearer ${apiToken}`

  const resp = await fetch(`${serverUrl}/api/v1/captures`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  })
  const data = await resp.json().catch(() => ({}))
  if (!resp.ok) {
    setBadge('×', '#B23B2E')
    throw new Error(data.error || `HTTP ${resp.status}`)
  }

  if (data.alreadyExists) {
    setBadge('✓', '#3C7A4A')
  } else if (payload.coverage?.transcript === 'missing' && payload.kind === 'video') {
    setBadge('!', '#A7651A')
  } else {
    setBadge('✓', '#3C7A4A')
    setTimeout(() => setBadge('', ''), 3500)
  }

  return { serverUrl, payload, response: data }
}

chrome.runtime.onInstalled.addListener(() => {
  void rebuildContextMenus()
})

chrome.runtime.onStartup.addListener(() => {
  void rebuildContextMenus()
})

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  try {
    if (info.menuItemId === 'folio-save-link' && info.linkUrl) {
      const { serverUrl, apiToken } = await getConfig()
      const headers = { 'Content-Type': 'application/json' }
      if (apiToken) headers.Authorization = `Bearer ${apiToken}`
      await fetch(`${serverUrl}/api/v1/captures`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: info.linkUrl })
      })
      setBadge('✓', '#3C7A4A')
      setTimeout(() => setBadge('', ''), 3000)
      return
    }
    if (info.menuItemId === 'folio-save') {
      await captureTab(tab)
    } else if (String(info.menuItemId).startsWith('folio-topic:')) {
      const slug = String(info.menuItemId).slice('folio-topic:'.length)
      await captureTab(tab, slug)
    }
  } catch (err) {
    chrome.notifications.create({
      type: 'basic',
      title: 'Folio 捕获失败',
      message: String(err.message || err).slice(0, 120),
      iconUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    })
  }
})

chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'capture-current-page') {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (tab) await captureTab(tab).catch(() => {})
  }
})

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'CAPTURE_ACTIVE_TAB') {
    chrome.tabs.query({ active: true, currentWindow: true })
      .then(([tab]) => captureTab(tab, msg.pinTopic || ''))
      .then(result => sendResponse({ ok: true, result }))
      .catch(err => sendResponse({ ok: false, error: String(err.message || err) }))
    return true
  }
  if (msg?.type === 'GET_TOPICS') {
    fetchTopics().then(topics => sendResponse({ ok: true, topics }))
    return true
  }
  if (msg?.type === 'REFRESH_MENUS') {
    rebuildContextMenus().then(() => sendResponse({ ok: true }))
    return true
  }
})
