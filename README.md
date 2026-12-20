# Personal Knowledge Wiki

把收藏过的 B站 / YouTube 视频、Reddit 帖子与网页，沉淀为 **人眼爱读、零数据库黑盒、Git 版本化、可溯源的个人 Markdown Wiki**（兼容免费版 Obsidian 与离线 HTML 预览）。

## 当前目录结构

- `wiki-builder/` — 零依赖 Node.js 编译与预览工具链
  - `ingest.mjs`：导入单篇视频总结为不可变 `sources/<id>.md`（带可跳转时间戳），自动归类并编译为连贯长文风格 `wiki/<topic>.md`（维基百科式上标角标 `[^n]` + 文末双链参考来源 + 断链/截断校验 + 自动 Git 提交）
  - `build-preview.mjs`：从 `my-wiki/` 实时生成单文件离线交互式浏览器预览（`preview.html`）
- `bili-denoiser/` — Bilibili-Evolved 信息流降噪自制组件（旧闻标红 / UP 黑名单 / 可选 AI 筛卡）
- `my-wiki/` — 独立 Git 仓库（Obsidian Vault，本地忽略不混入本代码仓）：存放 `index.md`、`sources/` 与 `wiki/`

## 快速运行

```bash
# 从 video-summarizer 输出目录编译 Wiki
node wiki-builder/ingest.mjs \
  --source-dir /home/he/Project/video-summarizer/output \
  --wiki-dir ./my-wiki

# 重建单文件离线交互预览
node wiki-builder/build-preview.mjs --wiki-dir ./my-wiki
```
