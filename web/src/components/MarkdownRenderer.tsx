import React from 'react'
import { Link } from 'react-router-dom'
import { wikiHref, type TopicRefItem, type WikiOutboundLink } from '../api'

interface MarkdownRendererProps {
  markdown: string
  refs?: TopicRefItem[]
  outboundLinks?: WikiOutboundLink[]
  onPeekSource?: (sourceId: string, timestampSec?: number) => void
  onSeekTime?: (sec: number) => void
  onCreateMissingWiki?: (targetPath: string, title: string) => void
}

function parseTimestampSec (label: string): number | null {
  const m = label.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/)
  if (!m) return null
  return m[3] !== undefined
    ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
    : Number(m[1]) * 60 + Number(m[2])
}

export function extractHeadings (md: string): { id: string; level: number; text: string }[] {
  const out: { id: string; level: number; text: string }[] = []
  let idx = 0
  for (const line of md.split(/\r?\n/)) {
    const m = line.match(/^(#{2,3})\s+(.+)$/)
    if (!m) continue
    const clean = m[2].replace(/\[([^\]]+)\]\([^)]+\)/g, '').replace(/\*\*/g, '').trim()
    out.push({ id: `sec-${idx++}`, level: m[1].length, text: clean })
  }
  return out
}

export function MarkdownRenderer ({ markdown, refs = [], outboundLinks = [], onPeekSource, onSeekTime, onCreateMissingWiki }: MarkdownRendererProps) {
  const refByNum = new Map(refs.map(r => [r.num, r]))
  const outboundByRaw = new Map(outboundLinks.map(l => [l.rawTarget.trim(), l]))
  // Strip bottom "## 参考来源" section when refs are rendered by dedicated component
  const mainMd = refs.length > 0 ? markdown.split(/\n---\s*\n+##\s*参考来源|\n##\s*参考来源/)[0] : markdown

  function renderInline (text: string, keyPrefix: string): React.ReactNode[] {
    const nodes: React.ReactNode[] = []
    const tokenRe = /(\[\^\d+\]|\[\[[^\]|\\]+(?:\\?\|.+?)?\]\]|\[[^\]]+\]\(https?:\/\/[^)]+\)|`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g
    let last = 0
    let match: RegExpExecArray | null
    let k = 0

    while ((match = tokenRe.exec(text)) !== null) {
      if (match.index > last) nodes.push(text.slice(last, match.index))
      const tok = match[0]
      const key = `${keyPrefix}-${k++}`

      if (tok.startsWith('[^')) {
        const num = Number(tok.slice(2, -1))
        const ref = refByNum.get(num)
        nodes.push(
          <button
            key={key}
            type="button"
            className="sup-fn"
            title={ref ? `[${num}] ${ref.title}（${ref.author}）— 点击右侧预览` : `[${num}]`}
            onClick={() => ref && onPeekSource?.(ref.id)}
          >
            {num}
          </button>
        )
      } else if (tok.startsWith('[[')) {
        const inner = tok.slice(2, -2)
        const sep = inner.indexOf('|')
        const rawTarget = (sep >= 0 ? inner.slice(0, sep) : inner).replace(/\\$/, '').trim()
        const label = (sep >= 0 ? inner.slice(sep + 1) : rawTarget).trim()
        const resolved = outboundByRaw.get(rawTarget)
        const cleanSourceId = rawTarget.replace(/^(?:\.\.\/)*sources\//, '').replace(/\.md$/i, '')
        const isSource = resolved?.kind === 'source' || /^(bilibili-|youtube-|reddit-|x-|web-)/.test(cleanSourceId)

        if (isSource) {
          const sid = resolved?.kind === 'source' ? resolved.target : cleanSourceId
          nodes.push(
            <button
              key={key}
              type="button"
              className="wikilink-source"
              onClick={() => onPeekSource?.(sid)}
              title={`预览源卡片：${sid}`}
            >
              {label}
            </button>
          )
        } else if (resolved?.kind === 'missing') {
          nodes.push(
            <button
              key={key}
              type="button"
              className="wikilink-missing"
              title={`尚无词条「${resolved.target}」— 点击创建`}
              onClick={() => onCreateMissingWiki?.(resolved.target, label)}
            >
              {label}
            </button>
          )
        } else {
          const dest = resolved?.kind === 'wiki' ? resolved.target : rawTarget
          nodes.push(<Link key={key} to={wikiHref(dest)} className="wikilink">{label}</Link>)
        }
      } else if (tok.startsWith('[')) {
        const lm = tok.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/)
        if (lm) {
          const sec = parseTimestampSec(lm[1])
          if (sec !== null && onSeekTime) {
            nodes.push(
              <button key={key} type="button" className="ts-chip" onClick={() => onSeekTime(sec)}>
                ▶ {lm[1]}
              </button>
            )
          } else {
            nodes.push(
              <a key={key} href={lm[2]} target="_blank" rel="noopener noreferrer" className={sec !== null ? 'ts-chip' : undefined}>
                {sec !== null ? `▶ ${lm[1]}` : lm[1]}
              </a>
            )
          }
        } else {
          nodes.push(tok)
        }
      } else if (tok.startsWith('`')) {
        nodes.push(<code key={key}>{tok.slice(1, -1)}</code>)
      } else if (tok.startsWith('**')) {
        nodes.push(<strong key={key}>{tok.slice(2, -2)}</strong>)
      } else if (tok.startsWith('*')) {
        nodes.push(<em key={key}>{tok.slice(1, -1)}</em>)
      }
      last = tokenRe.lastIndex
    }
    if (last < text.length) nodes.push(text.slice(last))
    return nodes
  }

  const lines = mainMd.split(/\r?\n/)
  const blocks: React.ReactNode[] = []
  let i = 0
  let headingIdx = 0
  let blockKey = 0

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }
    if (/^---+$/.test(line.trim())) {
      blocks.push(<hr key={blockKey++} style={{ border: 'none', borderTop: '1px solid var(--rule)', margin: '24px 0' }} />)
      i++
      continue
    }
    if (line.trim().startsWith('```')) {
      const buf: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith('```')) { buf.push(lines[i]); i++ }
      i++
      blocks.push(<pre key={blockKey++}><code>{buf.join('\n')}</code></pre>)
      continue
    }
    const hm = line.match(/^(#{1,4})\s+(.+)$/)
    if (hm) {
      const lvl = hm[1].length
      if (lvl === 1) { i++; continue } // H1 rendered by page header
      const id = lvl <= 3 ? `sec-${headingIdx++}` : undefined
      const Tag = (`h${lvl}`) as 'h2' | 'h3' | 'h4'
      blocks.push(<Tag key={blockKey++} id={id}>{renderInline(hm[2], `h${blockKey}`)}</Tag>)
      i++
      continue
    }
    if (line.startsWith('>')) {
      const buf: string[] = []
      while (i < lines.length && lines[i].startsWith('>')) {
        buf.push(lines[i].replace(/^>\s?/, ''))
        i++
      }
      blocks.push(
        <blockquote key={blockKey++}>
          {buf.map((b, bi) => (
            <p key={bi} style={{ margin: bi === buf.length - 1 ? 0 : '0 0 6px' }}>{renderInline(b, `bq${blockKey}-${bi}`)}</p>
          ))}
        </blockquote>
      )
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]+\s*$/.test(lines[i + 1])) {
      const splitRow = (r: string) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(c => c.replace(/\\\|/g, '|').trim())
      const headers = splitRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitRow(lines[i]))
        i++
      }
      blocks.push(
        <div key={blockKey++} style={{ overflowX: 'auto' }}>
          <table>
            <thead><tr>{headers.map((h, hi) => <th key={hi}>{renderInline(h, `th${blockKey}-${hi}`)}</th>)}</tr></thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>{headers.map((_, ci) => <td key={ci}>{renderInline(r[ci] || '', `td${blockKey}-${ri}-${ci}`)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )
      continue
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''))
        i++
      }
      blocks.push(<ul key={blockKey++}>{items.map((it, ii) => <li key={ii}>{renderInline(it, `ul${blockKey}-${ii}`)}</li>)}</ul>)
      continue
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''))
        i++
      }
      blocks.push(<ol key={blockKey++}>{items.map((it, ii) => <li key={ii}>{renderInline(it, `ol${blockKey}-${ii}`)}</li>)}</ol>)
      continue
    }
    const p: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4}\s|>|---+$|\s*[-*]\s+|\s*\d+\.\s+|```)/.test(lines[i])
    ) {
      if (lines[i].includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1])) break
      p.push(lines[i])
      i++
    }
    blocks.push(<p key={blockKey++}>{renderInline(p.join(' '), `p${blockKey}`)}</p>)
  }

  return <div className="prose-body">{blocks}</div>
}
