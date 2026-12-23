#!/usr/bin/env node
// Builds a zero-server interactive HTML Wiki Viewer from my-wiki/ Markdown files:
//   - my-wiki/preview.html         (standalone browser file, with light/dark theme)
//   - my-wiki/inline-preview.html  (T3 Code html_render compatible inline preview)

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

function parseArgs (argv) {
  const args = { wikiDir: path.join(ROOT_DIR, 'my-wiki') }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--wiki-dir') args.wikiDir = path.resolve(argv[++i])
  }
  return args
}

function parseFrontmatter (raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!m) return { meta: {}, body: raw }
  const meta = {}
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/)
    if (!kv) continue
    const k = kv[1]
    const v = kv[2].trim()
    try {
      meta[k] = JSON.parse(v)
    } catch {
      meta[k] = v.replace(/^["']|["']$/g, '')
    }
  }
  return { meta, body: raw.slice(m[0].length).trim() }
}

function loadWikiData (wikiDir) {
  const readMd = (filePath) => {
    const raw = fs.readFileSync(filePath, 'utf8')
    return parseFrontmatter(raw)
  }

  const indexPath = path.join(wikiDir, 'index.md')
  const indexDoc = fs.existsSync(indexPath) ? readMd(indexPath) : { meta: {}, body: '# Index' }

  const wikiDirPath = path.join(wikiDir, 'wiki')
  const topics = fs.existsSync(wikiDirPath)
    ? fs.readdirSync(wikiDirPath).filter(f => f.endsWith('.md')).sort().map(f => {
        const slug = f.slice(0, -3)
        const doc = readMd(path.join(wikiDirPath, f))
        return {
          id: slug,
          kind: 'wiki',
          title: doc.meta.title || slug,
          description: doc.meta.description || '',
          volatility: doc.meta.volatility || 'fast',
          sourceOldest: doc.meta.source_oldest || '',
          sourceNewest: doc.meta.source_newest || '',
          compiledAt: doc.meta.compiled_at || doc.meta.updated || '',
          lastChange: doc.meta.last_change || '',
          sourceCount: Number(doc.meta.source_count || (Array.isArray(doc.meta.sources) ? doc.meta.sources.length : 0)),
          sources: Array.isArray(doc.meta.sources) ? doc.meta.sources : [],
          body: doc.body
        }
      })
    : []

  const sourcesDirPath = path.join(wikiDir, 'sources')
  const sources = fs.existsSync(sourcesDirPath)
    ? fs.readdirSync(sourcesDirPath).filter(f => f.endsWith('.md')).sort().map(f => {
        const id = f.slice(0, -3)
        const doc = readMd(path.join(sourcesDirPath, f))
        return {
          id,
          kind: 'source',
          title: doc.meta.title || id,
          platform: doc.meta.platform || 'video',
          author: doc.meta.author || '',
          published: doc.meta.published || '',
          duration: doc.meta.duration || '',
          url: doc.meta.url || '',
          quality: doc.meta.quality || 'complete',
          topics: Array.isArray(doc.meta.topics) ? doc.meta.topics : [],
          tags: Array.isArray(doc.meta.tags) ? doc.meta.tags : [],
          body: doc.body
        }
      })
    : []

  return {
    meta: indexDoc.meta,
    indexBody: indexDoc.body,
    topics,
    sources
  }
}

function escapeScriptJson (obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
}

function buildHtml (data, { inlineMode = false } = {}) {
  const embeddedJson = escapeScriptJson(data)

  const standaloneVars = inlineMode ? '' : `
    :root {
      --background: #ffffff;
      --foreground: #14171f;
      --muted: #f3f5f8;
      --muted-foreground: #5c6678;
      --card: #f8f9fb;
      --card-foreground: #14171f;
      --secondary: #eef1f6;
      --secondary-foreground: #222938;
      --border: #dfe4ec;
      --primary: #2563eb;
      --primary-foreground: #ffffff;
      --accent: #0f766e;
      --accent-surface: rgba(15, 118, 110, 0.10);
      --warning: #b45309;
      --warning-surface: rgba(180, 83, 9, 0.10);
      --success: #15803d;
      --code-background: #eef1f6;
      --radius: 10px;
      --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Noto Sans SC", sans-serif;
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --background: #0f1218;
        --foreground: #e6ebf4;
        --muted: #171c26;
        --muted-foreground: #93a0b8;
        --card: #161b24;
        --card-foreground: #e6ebf4;
        --secondary: #1e2533;
        --secondary-foreground: #dbe3f0;
        --border: #273144;
        --primary: #60a5fa;
        --primary-foreground: #0b1120;
        --accent: #2dd4bf;
        --accent-surface: rgba(45, 212, 191, 0.12);
        --warning: #fbbf24;
        --warning-surface: rgba(251, 191, 36, 0.12);
        --success: #4ade80;
        --code-background: #1b2230;
      }
    }
    body {
      background: var(--background);
      color: var(--foreground);
      padding: 20px;
      max-width: 1120px;
      margin: 0 auto;
    }
  `

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Personal Knowledge Wiki</title>
  <style>
    * { box-sizing: border-box; }
    ${standaloneVars}
    body {
      font-family: var(--font-sans);
      font-size: 14px;
      line-height: 1.65;
      margin: ${inlineMode ? '0' : '0 auto'};
    }
    .wiki-shell {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .topbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 12px 14px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .brand-title {
      font-weight: 700;
      font-size: 15px;
      color: var(--foreground);
    }
    .stat-pill {
      font-size: 12px;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--secondary);
      color: var(--muted-foreground);
      white-space: nowrap;
    }
    .search-box {
      flex: 1 1 180px;
      max-width: 260px;
      padding: 6px 10px;
      font-size: 13px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--background);
      color: var(--foreground);
      outline: none;
    }
    .search-box:focus {
      border-color: var(--primary);
    }
    .tabs-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .tab-btn {
      appearance: none;
      border: 1px solid var(--border);
      background: var(--card);
      color: var(--foreground);
      padding: 6px 11px;
      border-radius: 999px;
      font-size: 12.5px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      transition: border-color 0.15s, background 0.15s;
    }
    .tab-btn:hover {
      border-color: var(--primary);
    }
    .tab-btn.active {
      background: var(--primary);
      color: var(--primary-foreground);
      border-color: var(--primary);
    }
    .tab-count {
      font-size: 11px;
      opacity: 0.8;
    }
    .doc-card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px 18px;
      min-width: 0;
    }
    .doc-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 12px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--border);
    }
    .doc-badge {
      font-size: 11.5px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 6px;
      background: var(--accent-surface, var(--secondary));
      color: var(--accent, var(--primary));
    }
    .doc-badge.warn {
      background: var(--warning-surface, var(--secondary));
      color: var(--warning, #b45309);
    }
    .back-btn {
      appearance: none;
      border: 1px solid var(--border);
      background: var(--secondary);
      color: var(--foreground);
      padding: 4px 10px;
      border-radius: 6px;
      font-size: 12px;
      cursor: pointer;
    }
    .back-btn:hover { border-color: var(--primary); }
    .md-content h1 { font-size: 20px; margin: 0 0 10px; line-height: 1.3; }
    .md-content h2 { font-size: 16px; margin: 18px 0 8px; padding-bottom: 4px; border-bottom: 1px solid var(--border); }
    .md-content h3 { font-size: 14.5px; margin: 14px 0 6px; }
    .md-content h4 { font-size: 13.5px; margin: 10px 0 4px; }
    .md-content p { margin: 8px 0; }
    .md-content ul, .md-content ol { margin: 8px 0; padding-left: 20px; }
    .md-content li { margin: 4px 0; }
    .md-content blockquote {
      margin: 10px 0;
      padding: 10px 14px;
      border-left: 3px solid var(--primary);
      background: var(--muted);
      border-radius: 0 8px 8px 0;
    }
    .md-content code {
      font-family: var(--font-mono);
      font-size: 12.5px;
      background: var(--code-background, var(--muted));
      padding: 1px 5px;
      border-radius: 4px;
    }
    .md-content pre {
      background: var(--code-background, var(--muted));
      padding: 12px;
      border-radius: 8px;
      overflow-x: auto;
      font-size: 12.5px;
    }
    .md-content pre code { background: none; padding: 0; }
    .table-wrap {
      overflow-x: auto;
      margin: 10px 0;
    }
    .md-content table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
    }
    .md-content th, .md-content td {
      border: 1px solid var(--border);
      padding: 7px 9px;
      text-align: left;
      vertical-align: top;
    }
    .md-content th {
      background: var(--muted);
      font-weight: 600;
      white-space: nowrap;
    }
    .md-content a {
      color: var(--primary);
      text-decoration: none;
    }
    .md-content a:hover { text-decoration: underline; }
    .wikilink {
      display: inline-block;
      font-size: 12px;
      font-weight: 500;
      padding: 0px 6px;
      margin: 0 1px;
      border-radius: 5px;
      background: var(--secondary);
      color: var(--primary);
      border: 1px solid var(--border);
      cursor: pointer;
      text-decoration: none !important;
      vertical-align: baseline;
    }
    .wikilink:hover {
      border-color: var(--primary);
      background: var(--muted);
    }
    .wikilink.topic-link {
      background: var(--accent-surface, var(--secondary));
      color: var(--accent, var(--primary));
    }
    .fn-ref {
      font-size: 10.5px;
      font-weight: 500;
      color: var(--muted-foreground);
      text-decoration: none !important;
      padding: 0 2px;
      margin-left: 1px;
      border-radius: 3px;
      cursor: pointer;
      vertical-align: super;
      line-height: 1;
      transition: color 0.15s, background 0.15s;
    }
    .fn-ref:hover {
      color: var(--primary);
      background: var(--secondary);
    }
    .ref-list {
      list-style: none;
      padding-left: 0 !important;
      margin-top: 8px;
      font-size: 12.5px;
      color: var(--muted-foreground);
    }
    .ref-list li {
      display: flex;
      gap: 8px;
      padding: 4px 0;
      border-bottom: 1px dashed var(--border);
    }
    .ref-list li:last-child { border-bottom: none; }
    .staleness-banner {
      margin: 0 0 12px;
      padding: 8px 12px;
      border-radius: 8px;
      font-size: 12.5px;
      background: var(--warning-surface, var(--muted));
      color: var(--warning, #b45309);
      border: 1px solid var(--border);
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 10px;
    }
    .banner-close {
      appearance: none;
      background: none;
      border: none;
      color: inherit;
      opacity: 0.7;
      font-size: 16px;
      line-height: 1;
      padding: 0 4px;
      cursor: pointer;
      flex-shrink: 0;
    }
    .banner-close:hover { opacity: 1; }
    .delta-banner {
      margin: 0 0 12px;
      padding: 8px 12px;
      border-radius: 8px;
      font-size: 12px;
      background: var(--muted);
      color: var(--muted-foreground);
      border: 1px solid var(--border);
    }
    .ref-num {
      font-family: var(--font-mono);
      font-size: 11.5px;
      color: var(--muted-foreground);
      min-width: 24px;
    }
    .source-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
      gap: 10px;
      margin-top: 10px;
    }
    .source-item {
      background: var(--muted);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
      cursor: pointer;
      transition: border-color 0.15s;
    }
    .source-item:hover { border-color: var(--primary); }
    .source-item-title {
      font-weight: 600;
      font-size: 13px;
      line-height: 1.4;
      margin-bottom: 5px;
      color: var(--foreground);
    }
    .source-item-meta {
      font-size: 11.5px;
      color: var(--muted-foreground);
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .topic-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
      gap: 10px;
      margin: 12px 0;
    }
    .topic-card {
      background: var(--muted);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px 14px;
      cursor: pointer;
      transition: border-color 0.15s;
    }
    .topic-card:hover { border-color: var(--primary); }
    .topic-card-head {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 8px;
      margin-bottom: 4px;
    }
    .topic-card-title { font-weight: 700; font-size: 14px; color: var(--foreground); }
    .topic-card-desc { font-size: 12.5px; color: var(--muted-foreground); margin: 0; }
    .collapse-toggle {
      margin-top: 12px;
      display: inline-block;
      font-size: 12.5px;
      color: var(--primary);
      cursor: pointer;
      background: none;
      border: 1px solid var(--border);
      padding: 5px 12px;
      border-radius: 6px;
    }
    .search-results {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .muted { color: var(--muted-foreground); }
  </style>
</head>
<body>
  <div class="wiki-shell">
    <div class="topbar">
      <div class="brand">
        <span class="brand-title">Personal Knowledge Wiki</span>
        <span class="stat-pill" id="statsPill"></span>
      </div>
      <input class="search-box" id="searchInput" type="search" placeholder="搜索词条、UP主、关键词..." />
    </div>
    <div class="tabs-bar" id="tabsBar"></div>
    <div class="doc-card" id="docView"></div>
  </div>

  <script id="wiki-data" type="application/json">${embeddedJson}</script>
  <script>
${String.raw`
    const DATA = JSON.parse(document.getElementById('wiki-data').textContent);
    const topicsById = Object.fromEntries(DATA.topics.map(t => [t.id, t]));
    const sourcesById = Object.fromEntries(DATA.sources.map(s => [s.id, s]));

    let currentView = { type: 'wiki', id: DATA.topics.find(t => t.id === 'Harness-Engineering')?.id || DATA.topics[0]?.id || 'index' };
    let historyStack = [];
    let searchQuery = '';
    const dismissedStale = new Set();
    try {
      const saved = JSON.parse(localStorage.getItem('pkw_dismissed_stale') || '[]');
      if (Array.isArray(saved)) saved.forEach(k => dismissedStale.add(k));
    } catch {}
    function dismissStaleKey (key) {
      dismissedStale.add(key);
      try { localStorage.setItem('pkw_dismissed_stale', JSON.stringify([...dismissedStale])); } catch {}
    }

    document.getElementById('statsPill').textContent =
      DATA.topics.length + ' 篇主题词条 · ' + DATA.sources.length + ' 篇视频卡片';

    function esc (s) {
      return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function shortSourceLabel (id) {
      const s = sourcesById[id];
      if (!s) return id;
      return s.title.length > 36 ? s.title.slice(0, 36) + '…' : s.title;
    }

    function renderInline (text, fnMap = {}) {
      let s = esc(text);
      // Inline code
      s = s.replace(/` + '`' + String.raw`([^` + '`' + String.raw`]+)` + '`' + String.raw`/g, '<code>$1</code>');
      // Subtle Wikipedia-style footnotes [^1]
      s = s.replace(/\[\^(\d+)\]/g, (_, num) => {
        const sid = fnMap[num];
        if (sid && sourcesById[sid]) {
          const src = sourcesById[sid];
          return '<a href="#" class="fn-ref" title="来源 [' + num + ']：' + esc(src.title) + '（' + esc(src.author) + '）" data-nav="source:' + esc(sid) + '">[' + num + ']</a>';
        }
        return '<sup class="fn-ref">[' + num + ']</sup>';
      });
      // Wikilinks [[target|label]] or [[target]] (handles escaped \| and brackets inside label like [前瞻体验])
      s = s.replace(/\[\[([^\]|\\]+)(?:\\?\|(.+?))?\]\]/g, (_, rawTarget, rawLabel) => {
        const target = rawTarget.trim();
        if (target === 'index') {
          return '<a href="#" class="wikilink topic-link" data-nav="index:index">' + (rawLabel ? rawLabel.trim() : '首页索引') + '</a>';
        }
        if (topicsById[target]) {
          const label = rawLabel ? rawLabel.trim() : topicsById[target].title;
          return '<a href="#" class="wikilink topic-link" data-nav="wiki:' + esc(target) + '">' + esc(label) + '</a>';
        }
        if (sourcesById[target]) {
          const label = rawLabel ? rawLabel.trim() : shortSourceLabel(target);
          return '<a href="#" style="color:var(--primary);text-decoration:none" title="' + esc(sourcesById[target].title) + '" data-nav="source:' + esc(target) + '">' + esc(label) + '</a>';
        }
        return '<span class="wikilink">' + esc(rawLabel || target) + '</span>';
      });
      // Markdown links [text](url)
      s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
      // Bold & italic
      s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
      return s;
    }

    function renderMarkdown (md, sourceIds = []) {
      const fnMap = {};
      sourceIds.forEach((sid, idx) => { fnMap[String(idx + 1)] = sid; });
      const lines = md.split(/\r?\n/);
      let out = [];
      let i = 0;
      const fence = '` + '```' + String.raw`';
      while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) { i++; continue; }
        if (/^---+$/.test(line.trim())) { out.push('<hr style="border:none;border-top:1px solid var(--border);margin:16px 0" />'); i++; continue; }
        // Footnote definition block [^1]: ...
        if (/^\[\^(\d+)\]:\s+/.test(line)) {
          let items = [];
          while (i < lines.length && /^\[\^(\d+)\]:\s+/.test(lines[i])) {
            const fm = lines[i].match(/^\[\^(\d+)\]:\s+(.*)$/);
            items.push('<li><span class="ref-num">[' + fm[1] + ']</span><span>' + renderInline(fm[2], fnMap) + '</span></li>');
            i++;
          }
          out.push('<ul class="ref-list">' + items.join('') + '</ul>');
          continue;
        }
        // Code fence
        if (line.trim().startsWith(fence)) {
          let buf = [];
          i++;
          while (i < lines.length && !lines[i].trim().startsWith(fence)) { buf.push(lines[i]); i++; }
          i++;
          out.push('<pre><code>' + esc(buf.join('\n')) + '</code></pre>');
          continue;
        }
        // Headings
        const hm = line.match(/^(#{1,4})\s+(.*)$/);
        if (hm) {
          const lvl = hm[1].length;
          out.push('<h' + lvl + '>' + renderInline(hm[2], fnMap) + '</h' + lvl + '>');
          i++;
          continue;
        }
        // Blockquote
        if (line.startsWith('>')) {
          let buf = [];
          while (i < lines.length && lines[i].startsWith('>')) {
            buf.push(lines[i].replace(/^>\s?/, ''));
            i++;
          }
          out.push('<blockquote>' + buf.map(l => renderInline(l, fnMap)).join('<br/>') + '</blockquote>');
          continue;
        }
        // Table
        if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]+\s*$/.test(lines[i + 1])) {
          const splitRow = r => r.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(c => c.replace(/\\\|/g, '|').trim());
          const headers = splitRow(line);
          i += 2;
          const rows = [];
          while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
            rows.push(splitRow(lines[i]));
            i++;
          }
          let html = '<div class="table-wrap"><table><thead><tr>' + headers.map(h => '<th>' + renderInline(h, fnMap) + '</th>').join('') + '</tr></thead><tbody>';
          for (const r of rows) {
            html += '<tr>' + headers.map((_, idx) => '<td>' + renderInline(r[idx] || '', fnMap) + '</td>').join('') + '</tr>';
          }
          html += '</tbody></table></div>';
          out.push(html);
          continue;
        }
        // Unordered list
        if (/^\s*[-*]\s+/.test(line)) {
          let items = [];
          while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
            items.push('<li>' + renderInline(lines[i].replace(/^\s*[-*]\s+/, ''), fnMap) + '</li>');
            i++;
          }
          out.push('<ul>' + items.join('') + '</ul>');
          continue;
        }
        // Ordered list
        if (/^\s*\d+\.\s+/.test(line)) {
          let items = [];
          while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
            items.push('<li>' + renderInline(lines[i].replace(/^\s*\d+\.\s+/, ''), fnMap) + '</li>');
            i++;
          }
          out.push('<ol>' + items.join('') + '</ol>');
          continue;
        }
        // Paragraph
        let p = [];
        while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|>|---+$|\s*[-*]\s+|\s*\d+\.\s+|\[\^\d+\]:\s+)/.test(lines[i]) && !lines[i].trim().startsWith(fence)) {
          if (lines[i].includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1])) break;
          p.push(lines[i]);
          i++;
        }
        out.push('<p>' + renderInline(p.join(' '), fnMap) + '</p>');
      }
      return out.join('\n');
    }

    function navigate (type, id, pushHistory = true) {
      if (pushHistory && (currentView.type !== type || currentView.id !== id)) {
        historyStack.push({ ...currentView });
      }
      searchQuery = '';
      document.getElementById('searchInput').value = '';
      currentView = { type, id };
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function renderTabs () {
      const bar = document.getElementById('tabsBar');
      const btns = [
        { type: 'index', id: 'index', label: '总览目录', count: DATA.sources.length + '源' },
        ...DATA.topics.map(t => ({ type: 'wiki', id: t.id, label: t.title, count: t.sourceCount })),
        { type: 'sources', id: 'all', label: '全部视频卡片', count: DATA.sources.length }
      ];
      bar.innerHTML = btns.map(b => {
        const active = !searchQuery && currentView.type === b.type && (b.type !== 'wiki' || currentView.id === b.id);
        return '<button class="tab-btn' + (active ? ' active' : '') + '" data-nav="' + b.type + ':' + esc(b.id) + '">' +
          esc(b.label) + ' <span class="tab-count">' + esc(b.count) + '</span></button>';
      }).join('');
    }

    function renderSearch (q) {
      const needle = q.toLowerCase();
      const matchedTopics = DATA.topics.filter(t =>
        (t.title + ' ' + t.description + ' ' + t.body).toLowerCase().includes(needle)
      );
      const matchedSources = DATA.sources.filter(s =>
        (s.title + ' ' + s.author + ' ' + s.body + ' ' + s.tags.join(' ')).toLowerCase().includes(needle)
      );
      let html = '<div class="doc-toolbar"><span class="doc-badge">搜索结果：“' + esc(q) + '”</span>' +
        '<span class="muted">命中 ' + matchedTopics.length + ' 篇词条 · ' + matchedSources.length + ' 篇视频卡片</span></div>';
      if (matchedTopics.length) {
        html += '<h3>匹配主题词条</h3><div class="topic-grid">' + matchedTopics.map(t =>
          '<div class="topic-card" data-nav="wiki:' + esc(t.id) + '"><div class="topic-card-head"><span class="topic-card-title">' +
          esc(t.title) + '</span><span class="stat-pill">' + t.sourceCount + ' 篇</span></div><p class="topic-card-desc">' +
          esc(t.description) + '</p></div>'
        ).join('') + '</div>';
      }
      if (matchedSources.length) {
        html += '<h3>匹配视频卡片</h3><div class="source-grid">' + matchedSources.map(s =>
          '<div class="source-item" data-nav="source:' + esc(s.id) + '"><div class="source-item-title">' + esc(s.title) +
          '</div><div class="source-item-meta"><span>' + esc(s.author) + '</span><span>' + esc(s.published) + '</span><span>' + esc(s.duration) + '</span></div></div>'
        ).join('') + '</div>';
      }
      if (!matchedTopics.length && !matchedSources.length) {
        html += '<p class="muted">没有找到匹配内容。</p>';
      }
      return html;
    }

    function render () {
      renderTabs();
      const view = document.getElementById('docView');
      if (searchQuery.trim()) {
        view.innerHTML = renderSearch(searchQuery.trim());
        return;
      }

      if (currentView.type === 'index') {
        const sortedTopics = [...DATA.topics].sort((a, b) => b.sourceCount - a.sourceCount);
        const cards = sortedTopics.map(t => {
          const firstPara = t.body.split(/\r?\n\r?\n/)
            .map(b => b.trim())
            .find(b => b && !b.startsWith('#') && !b.startsWith('---') && !b.startsWith('|'));
          const snippet = firstPara
            ? firstPara.replace(/^>\s*/, '').replace(/\[\^\d+\]/g, '').replace(/\[\[[^\]]+\]\]/g, '').replace(/\*\*/g, '').trim().slice(0, 115) + '…'
            : t.description;
          return '<div class="topic-card" data-nav="wiki:' + esc(t.id) + '">' +
            '<div class="topic-card-head"><span class="topic-card-title">' + esc(t.title) + '</span>' +
            '<span class="stat-pill">✅ ' + t.sourceCount + ' 篇综合</span></div>' +
            '<p class="topic-card-desc">' + esc(snippet) + '</p></div>';
        }).join('');
        const recentSources = [...DATA.sources]
          .sort((a, b) => (b.published || '').localeCompare(a.published || ''))
          .slice(0, 6)
          .map(s =>
            '<div class="source-item" data-nav="source:' + esc(s.id) + '">' +
            '<div class="source-item-title">' + esc(s.title) + '</div>' +
            '<div class="source-item-meta"><span>' + esc(s.author) + '</span><span>' + esc(s.published) + '</span><span>' + esc(s.duration) + '</span>' +
            (s.quality !== 'complete' ? '<span style="color:var(--warning)">⚠️ partial</span>' : '') +
            '</div></div>'
          ).join('');
        view.innerHTML =
          '<div class="doc-toolbar"><span class="doc-badge">Wiki 首页 · index.md</span><span class="muted">21 篇收藏视频 → 5 篇交叉引用词条 · 点击任意卡片浏览</span></div>' +
          '<div class="topic-grid">' + cards + '</div>' +
          '<div style="display:flex;align-items:center;justify-content:space-between;margin:16px 0 6px"><strong style="font-size:13.5px">最近收录的原始视频卡片（sources/ 只增不改）</strong>' +
          '<button class="back-btn" data-nav="sources:all">查看全部 ' + DATA.sources.length + ' 篇 →</button></div>' +
          '<div class="source-grid">' + recentSources + '</div>';
        return;
      }

      if (currentView.type === 'sources') {
        const cards = DATA.sources.map(s =>
          '<div class="source-item" data-nav="source:' + esc(s.id) + '">' +
          '<div class="source-item-title">' + esc(s.title) + '</div>' +
          '<div class="source-item-meta"><span>' + esc(s.author) + '</span><span>' + esc(s.published) + '</span><span>' + esc(s.duration) + '</span>' +
          (s.quality !== 'complete' ? '<span style="color:var(--warning)">⚠️ partial</span>' : '') +
          '</div></div>'
        ).join('');
        view.innerHTML =
          '<div class="doc-toolbar"><span class="doc-badge">全部原始视频卡片 · sources/</span><span class="muted">共 ' + DATA.sources.length + ' 篇（只增不改）</span></div>' +
          '<div class="source-grid">' + cards + '</div>';
        return;
      }

      if (currentView.type === 'wiki') {
        const t = topicsById[currentView.id] || DATA.topics[0];
        if (!t) { view.innerHTML = '<p>暂无词条</p>'; return; }
        const backBtn = historyStack.length ? '<button class="back-btn" id="backBtn">← 返回上一页</button>' : '';
        const spanText = (t.sourceOldest && t.sourceNewest)
          ? ('来源覆盖 ' + t.sourceOldest + ' ~ ' + t.sourceNewest + (t.compiledAt ? ' · ' + t.compiledAt + ' 编译' : ''))
          : ('综合 ' + t.sourceCount + ' 篇视频');
        let staleHtml = '';
        if (t.volatility === 'fast' && /^\d{4}-\d{2}-\d{2}$/.test(t.sourceNewest || '')) {
          const staleKey = t.id + '@' + t.sourceNewest;
          const daysOld = Math.floor((Date.now() - new Date(t.sourceNewest + 'T00:00:00Z').getTime()) / 86400000);
          if (daysOld >= 180 && !dismissedStale.has(staleKey)) {
            const months = Math.round(daysOld / 30);
            staleHtml = '<div class="staleness-banner" id="staleBanner"><span>🕒 <strong>来源较旧提醒</strong>：本词条属快速演进领域（<code>volatility: fast</code>），最新来源发布于 ' +
              esc(t.sourceNewest) + '（距今约 ' + months + ' 个月），具体工具版本与参数可能已变化，阅读下方快照时请注意时点。</span>' +
              '<button class="banner-close" type="button" title="关闭提醒" aria-label="关闭提醒" data-dismiss-stale="' + esc(staleKey) + '">×</button></div>';
          }
        }
        const deltaHtml = t.lastChange
          ? '<div class="delta-banner"><strong>最近编译变更</strong>：' + esc(t.lastChange).replace(/\n/g, '<br/>') + '</div>'
          : '';
        view.innerHTML =
          '<div class="doc-toolbar"><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
          '<span class="doc-badge">Wiki 词条 · ' + (t.volatility === 'fast' ? '⚡快变' : '🌲常青') + '</span>' +
          '<span class="muted">' + esc(spanText) + '</span></div>' + backBtn + '</div>' +
          staleHtml + deltaHtml +
          '<div class="md-content">' + renderMarkdown(t.body, t.sources) + '</div>';
        return;
      }

      if (currentView.type === 'source') {
        const s = sourcesById[currentView.id];
        if (!s) { view.innerHTML = '<p>未找到源卡片</p>'; return; }
        const backBtn = historyStack.length ? '<button class="back-btn" id="backBtn">← 返回词条</button>' : '';
        const qBadge = s.quality === 'complete'
          ? '<span class="doc-badge">原始卡片 · sources/' + esc(s.id) + '.md</span>'
          : '<span class="doc-badge warn">⚠️ 数据残缺 · sources/' + esc(s.id) + '.md</span>';
        view.innerHTML =
          '<div class="doc-toolbar"><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
          qBadge +
          (s.url ? '<a href="' + esc(s.url) + '" target="_blank" rel="noopener noreferrer" style="font-size:12px">打开原视频 ↗</a>' : '') +
          '</div>' + backBtn + '</div>' +
          '<div class="md-content">' + renderMarkdown(s.body) + '</div>';
      }
    }

    document.addEventListener('click', (e) => {
      const dismissBtn = e.target && e.target.closest ? e.target.closest('[data-dismiss-stale]') : null;
      if (dismissBtn) {
        dismissStaleKey(dismissBtn.getAttribute('data-dismiss-stale'));
        const banner = document.getElementById('staleBanner');
        if (banner) banner.remove();
        return;
      }
      if (e.target && e.target.id === 'backBtn') {
        const prev = historyStack.pop();
        if (prev) navigate(prev.type, prev.id, false);
        return;
      }
      const el = e.target.closest('[data-nav]');
      if (!el) return;
      e.preventDefault();
      const [type, ...rest] = el.getAttribute('data-nav').split(':');
      navigate(type, rest.join(':'), true);
    });

    document.getElementById('searchInput').addEventListener('input', (e) => {
      searchQuery = e.target.value;
      render();
    });

    render();
`}
  </script>
</body>
</html>`
}

function compactDataForInline (data) {
  const wikiSourceIds = new Set(data.topics.flatMap(t => t.sources || []))
  return {
    ...data,
    indexBody: '',
    sources: data.sources.map(s => {
      const cap = wikiSourceIds.has(s.id) ? 1400 : 280
      if (s.body.length <= cap) return s
      return {
        ...s,
        body: s.body.slice(0, cap) + '\n\n> *（完整精炼正文见本地文件 `sources/' + s.id + '.md` 或离线版 `preview.html`）*'
      }
    })
  }
}

function main () {
  const args = parseArgs(process.argv.slice(2))
  const data = loadWikiData(args.wikiDir)
  const standaloneHtml = buildHtml(data, { inlineMode: false })
  const inlineHtml = buildHtml(compactDataForInline(data), { inlineMode: true })

  const standalonePath = path.join(args.wikiDir, 'preview.html')
  const inlinePath = path.join(args.wikiDir, 'inline-preview.html')
  fs.writeFileSync(standalonePath, standaloneHtml, 'utf8')
  fs.writeFileSync(inlinePath, inlineHtml, 'utf8')
  console.log(`[preview] Built ${standalonePath} (${(standaloneHtml.length / 1024).toFixed(1)} KB)`)
  console.log(`[preview] Built ${inlinePath} (${(inlineHtml.length / 1024).toFixed(1)} KB)`)
}

main()
