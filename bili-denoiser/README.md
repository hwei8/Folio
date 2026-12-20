# B站信息流降噪（Bilibili-Evolved 自定义组件 · Step 1）

**零后端、零 Docker、单文件导入即用**：直接在浏览器当前登录态对 B站首页推荐 / 搜索页 / 动态流 / 播放页右侧推荐做两层降噪：

1. **0ms 本地硬规则**（不填 API Key 也能立刻用）
   - **旧闻防伪装**：超过 30 天打橙色标签 `旧 · X个月前`，超过 1 年打红色醒目标签 `⚠️ X年前旧闻 · YYYY-MM-DD` 并自动置灰（专治两年前旧闻伪装最新消息）。
   - **一键拉黑 UP** & **关键词屏蔽**：卡片底部点「拉黑UP」立即屏蔽并持久化。
2. **AI 批量筛卡（默认免后端直连模式）**
   - 浏览器通过 Bilibili-Evolved 的 `GM_xmlhttpRequest` 直连 OpenAI 兼容接口（OpenRouter / DeepSeek / OpenCode 等），每屏最多 20 张卡打包 1 次调用，按 BV 号写入 `localStorage` 缓存不重复花钱。
   - 默认模式为 `dim`（半透明置灰 + 简短原因标签），悬停可看清、点「误判」立即恢复；确认准度后再切 `hide`。右下角悬浮胶囊支持一键「透视全部」和「重扫」。

## 2 步极速安装（推荐：免后端直连）

1. 打开任意 B站页面 → 点开 **Bilibili-Evolved 设置面板 → 功能库 → 本地添加**，选择文件：
   - [`component/bili-denoiser.js`](./component/bili-denoiser.js)
2. 刷新 B站页面，旧闻标红/拉黑UP已生效；如需开启 AI 批量筛卡，在 Bilibili-Evolved 设置里找到 **「B站信息流降噪」**：
   - `AI 调用方式` 保持 `direct`
   - 填好 `直连 API Base URL`（默认 `https://openrouter.ai/api/v1`）、`直连 API Key`、`直连模型名`（默认 `google/gemini-2.5-flash-lite`）
   - 刷新页面（首次请求外部 API 时油猴弹窗点「总是允许」）即可生效。

## 可选：本地服务模式（为后续 Step 2 Wiki 留口）
若后续需要本地持久缓存或接 Step 2 Markdown Wiki，可启动零依赖服务并在插件设置把 `aiMode` 改为 `server`：
```bash
node /root/Project/memory/bili-denoiser/server.mjs
```
（也支持直接在 Bilibili-Evolved 功能库「链接添加」填 `http://127.0.0.1:3789/bili-denoiser.js`）

## 验证测试
```bash
node --test /root/Project/memory/bili-denoiser/test.mjs
```
