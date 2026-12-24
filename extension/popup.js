const metaLine = document.getElementById('metaLine')
const titleLine = document.getElementById('titleLine')
const statusLine = document.getElementById('statusLine')
const topicChips = document.getElementById('topicChips')
const openWorkbench = document.getElementById('openWorkbench')
const toggleSettings = document.getElementById('toggleSettings')
const settingsBox = document.getElementById('settingsBox')
const serverUrlInput = document.getElementById('serverUrlInput')
const apiTokenInput = document.getElementById('apiTokenInput')
const saveSettingsBtn = document.getElementById('saveSettingsBtn')

let activeServerUrl = 'http://127.0.0.1:3790'
let activeSourceId = ''
let selectedTopics = new Set()
let interacted = false

document.addEventListener('pointerdown', () => { interacted = true })

async function init () {
  const saved = await chrome.storage.sync.get(['serverUrl', 'apiToken'])
  activeServerUrl = (saved.serverUrl || 'http://127.0.0.1:3790').replace(/\/+$/, '')
  serverUrlInput.value = activeServerUrl
  apiTokenInput.value = saved.apiToken || ''

  // 1. Load fixed topics for 1-click optional assignment
  chrome.runtime.sendMessage({ type: 'GET_TOPICS' }, (res) => {
    if (!res?.ok) return
    topicChips.innerHTML = ''
    for (const t of res.topics || []) {
      const btn = document.createElement('button')
      btn.className = 'chip'
      btn.textContent = t.title
      btn.onclick = async () => {
        interacted = true
        if (!activeSourceId) return
        if (selectedTopics.has(t.slug)) selectedTopics.delete(t.slug)
        else selectedTopics.add(t.slug)
        btn.classList.toggle('active', selectedTopics.has(t.slug))
        const headers = { 'Content-Type': 'application/json' }
        if (apiTokenInput.value.trim()) headers.Authorization = `Bearer ${apiTokenInput.value.trim()}`
        await fetch(`${activeServerUrl}/api/v1/sources/${encodeURIComponent(activeSourceId)}/topics`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ topics: [...selectedTopics] })
        }).catch(() => {})
      }
      topicChips.appendChild(btn)
    }
  })

  // 2. Immediately trigger one-click capture on popup open!
  chrome.runtime.sendMessage({ type: 'CAPTURE_ACTIVE_TAB' }, (res) => {
    if (!res?.ok) {
      statusLine.className = 'status err'
      statusLine.textContent = `✕ 捕获失败：${res?.error || '请确认 Folio 服务已启动'}`
      return
    }
    const { serverUrl, payload, response } = res.result
    activeServerUrl = serverUrl
    activeSourceId = response.sourceId || ''
    const kindNames = { video: '视频', discussion: 'Reddit', thread: '推文串', article: '长文' }
    const subOk = payload.video?.transcript?.segments?.length ? ' · 已直取字幕 ✓' : ''
    metaLine.textContent = `${kindNames[payload.kind] || '页面'} · ${payload.platform}${subOk}`
    titleLine.textContent = response.title || payload.metadata?.title || payload.url

    if (response.alreadyExists) {
      statusLine.className = 'status ok'
      statusLine.textContent = `✓ 已在库中${response.topics?.length ? ` · 归属 ${response.topics.join(', ')}` : ''}`
      ;(response.topics || []).forEach(s => selectedTopics.add(s))
      openWorkbench.href = `${activeServerUrl}/s/${encodeURIComponent(activeSourceId)}`
    } else {
      statusLine.className = 'status ok'
      statusLine.textContent = '✓ 已加入采集队列（无需等待，4 秒后自动关闭）'
      openWorkbench.href = `${activeServerUrl}/inbox`
      setTimeout(() => { if (!interacted) window.close() }, 4200)
    }
  })
}

openWorkbench.addEventListener('click', (e) => {
  e.preventDefault()
  chrome.tabs.create({ url: openWorkbench.href || activeServerUrl })
})

toggleSettings.addEventListener('click', (e) => {
  e.preventDefault()
  interacted = true
  settingsBox.style.display = settingsBox.style.display === 'none' ? 'block' : 'none'
})

saveSettingsBtn.addEventListener('click', async () => {
  await chrome.storage.sync.set({
    serverUrl: serverUrlInput.value.trim() || 'http://127.0.0.1:3790',
    apiToken: apiTokenInput.value.trim()
  })
  chrome.runtime.sendMessage({ type: 'REFRESH_MENUS' }, () => {
    statusLine.className = 'status ok'
    statusLine.textContent = '✓ 服务配置已保存并同步专题菜单'
  })
})

init()
