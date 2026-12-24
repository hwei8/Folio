# Folio — Personal Knowledge Capture & Markdown Wiki Workbench

面向 **1M 多模态上下文** 的个人知识捕获、精炼阅读与双层 Markdown Wiki 工作台（彻底取代老旧 `video-summarizer`）：

- **Chrome MV3 扩展 (`extension/`)**：在浏览器当前登录态直取 B站/YouTube 元数据与字幕、Reddit 评论树 DOM、X Thread、新闻长文正文（不上传 Cookie，`yt-dlp` 仅作兜底）。
- **统一单体后端 (`server/`)**：零第三方依赖 Node.js ESM + 内置 `node:sqlite` WAL/FTS5 混合检索 + SSE 实时队列 + 1M 上下文单次多模态提炼（支持 Video / Reddit / X / Article）+ FFmpeg 场景/语义锚点 WebP 抽帧与临时媒体自动回收。
- **编辑部级前端 (`web/`)**：React 19 + TypeScript + Vite，Paper（暖纸亮色）/ Graphite（精致石墨暗色）双主题，支持 书房 Home、5+ 篇专题手册（含右侧 Peek 溯源抽屉）、四类原生沉浸式阅读器、`⌘K` 全局直跳锚点搜索与实时采集队列。
- **双层不可变 Markdown Wiki (`wiki-builder/` + `my-wiki/`)**：`cards/*.json` + `sources/*.md` + `evidence/*.json` + 固定专题注册表 `wiki-manifest.json` + 增量 Delta 核验与 3 道安全闸门 + Git 版本化。

## 快速启动

```bash
# 1. 构建前端（首次或改动 web/ 后执行）
cd web && npm install && npm run build && cd ..

# 2. 启动 Folio 服务（默认监听 http://127.0.0.1:3790，自动索引 my-wiki/ 全部 148 篇卡片与 5 篇专题）
node server/index.mjs
```

打开浏览器访问 `http://127.0.0.1:3790` 即可使用。

## 安装 Chrome 扩展

1. Chrome 打开 `chrome://extensions` → 开启右上角「开发者模式」；
2. 点击「加载已解压的扩展程序」，选择 `/home/he/Project/memory/extension`；
3. 在任意 B站 / YouTube / Reddit / X / 文章页面点工具栏图标或按 `Alt+Shift+S` 一键捕获（右键菜单支持直接「保存并归入专题」）。

## 测试

```bash
node --test server/folio.test.mjs
```
