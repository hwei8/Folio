// Explicit click-to-capture popup (NO auto-capture on open — prevents accidental saves!)

const metaLine = document.getElementById('metaLine')
const titleLine = document.getElementById('titleLine')
const urlLine = document.getElementById('urlLine')
const captureBtn = document.getElementById('captureBtn')
const statusLine = document.getElementById('statusLine')
const topicChips = document.getElementById('topicChips')
const openWorkbench = document.getElementById('openWorkbench')
const toggleSettings = document.getElementById('toggleSettings')
const settingsBox = document.getElementById('settingsBox')
const serverUrlInput = document.getElementById('serverUrlInput')
const apiTokenInput = document.getElementById('apiTokenInput')
const saveSettingsBtn = document.getElementById('saveSettingsBtn')

let activeServerUrl = 'http://127.0.0.1:3790'
let currentTab = null
let selectedTopic = ''

function isInternalOrSelfUrl (tabUrl, serverUrl) {
  if (!tabUrl || !/^https?:\/\//i.test(tabUrl)) return true
  try {
    const a = new URL(tabUrl)
    const b = new URL(serverUrl)
    return a.origin === b.origin
  } catch {
    return false
  }
}

async function loadTopicsAndStatus () {
  // Load fixed topics (single optional pin before clicking Save)
  chrome.runtime.sendMessage({ type: 'GET_TOPICS' }, (res) => {
    topicChips.innerHTML = ''
    if (!res?.ok || !(res.topics || []).length) {
      topicChips.innerHTML = '<span class="meta">未连上服务（请先点右下角「服务设置」配置地址）</span>'
      return
    }
    for (const t of res.topics) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'chip'
      btn.textContent = t.title
      btn.onclick = () => {
        selectedTopic = selectedTopic === t.slug ? '' : t.slug
        for (const el of topicChips.querySelectorAll('.chip')) {
          el.classList.toggle('active', el.textContent === t.title && selectedTopic === t.slug)
        }
      }
      topicChips.appendChild(btn)
    }
  })

  if (!currentTab?.url) return
  if (isInternalOrSelfUrl(currentTab.url, activeServerUrl)) {
    captureBtn.disabled = true
    statusLine.className = 'status warn'
    statusLine.textContent = '当前为浏览器内部页或 Folio 自身页面，已防误采。'
    return
  }

  captureBtn.disabled = false
  // Read-only check whether this URL is already saved
  try {
    const headers = apiTokenInput.value.trim() ? { Authorization: `Bearer ${apiTokenInput.value.trim()}` } : {}
    const r = await fetch(`${activeServerUrl}/api/v1/check?url=${encodeURIComponent(currentTab.url)}`, { headers })
    if (r.ok) {
      const info = await r.json()
      const kindNames = { video: '视频', discussion: 'Reddit', thread: '推文串', article: '长文' }
      if (info.kind) metaLine.textContent = `${kindNames[info.kind] || '页面'} · ${info.platform || 'web'}`
      if (info.exists) {
        statusLine.className = 'status ok'
        statusLine.textContent = `✓ 已在库中${info.topics?.length ? `（${info.topics.join(', ')}）` : ''}`
        captureBtn.textContent = '已在库中 — 点此在 Folio 打开'
        captureBtn.onclick = () => chrome.tabs.create({ url: `${activeServerUrl}/s/${encodeURIComponent(info.sourceId)}` })
      }
    }
  } catch {
    // Server offline; user can open settings without triggering any capture!
  }
}

async function init () {
  const saved = await chrome.storage.sync.get(['serverUrl', 'apiToken'])
  activeServerUrl = (saved.serverUrl || 'http://127.0.0.1:3790').replace(/\/+$/, '')
  serverUrlInput.value = activeServerUrl
  apiTokenInput.value = saved.apiToken || ''
  openWorkbench.href = activeServerUrl

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  currentTab = tab || null
  titleLine.textContent = currentTab?.title || '无标题页面'
  urlLine.textContent = currentTab?.url || ''

  await loadTopicsAndStatus()
}

captureBtn.addEventListener('click', () => {
  if (!currentTab || captureBtn.disabled) return
  captureBtn.disabled = true
  statusLine.className = 'status'
  statusLine.textContent = '◌ 正在提取元数据与字幕/正文…'

  chrome.runtime.sendMessage({ type: 'CAPTURE_ACTIVE_TAB', pinTopic: selectedTopic }, (res) => {
    if (!res?.ok) {
      captureBtn.disabled = false
      statusLine.className = 'status err'
      statusLine.textContent = `✕ 捕获失败：${res?.error || '请检查服务地址'}`
      return
    }
    const { serverUrl, payload, response } = res.result
    activeServerUrl = serverUrl
    const subOk = payload.video?.transcript?.segments?.length ? ' · 已直取字幕 ✓' : ''
    statusLine.className = 'status ok'
    if (response.alreadyExists) {
      statusLine.textContent = '✓ 已在库中，未重复创建'
      openWorkbench.href = `${activeServerUrl}/s/${encodeURIComponent(response.sourceId)}`
    } else {
      statusLine.textContent = `✓ 已加入采集队列${subOk}`
      openWorkbench.href = `${activeServerUrl}/inbox`
    }
    captureBtn.textContent = '✓ 已提交'
  })
})

openWorkbench.addEventListener('click', (e) => {
  e.preventDefault()
  chrome.tabs.create({ url: openWorkbench.href || activeServerUrl })
})

toggleSettings.addEventListener('click', (e) => {
  e.preventDefault()
  settingsBox.style.display = settingsBox.style.display === 'none' ? 'block' : 'none'
})

saveSettingsBtn.addEventListener('click', async () => {
  activeServerUrl = (serverUrlInput.value.trim() || 'http://127.0.0.1:3790').replace(/\/+$/, '')
  await chrome.storage.sync.set({
    serverUrl: activeServerUrl,
    apiToken: apiTokenInput.value.trim()
  })
  openWorkbench.href = activeServerUrl
  chrome.runtime.sendMessage({ type: 'REFRESH_MENUS' }, () => {
    statusLine.className = 'status ok'
    statusLine.textContent = '✓ 服务地址已保存，右键专题菜单已同步'
    void loadTopicsAndStatus()
  })
})

init()
