// Filesystem-First Wiki Tree Scanner, Wikilink Resolver & Backlink Graph
// Zero manifest required: any .md file inside my-wiki/wiki/** automatically appears in the tree,
// resolves [[wikilinks]] (to other wiki pages OR sources/<id> cards), and computes Backlinks.

import fs from 'node:fs'
import path from 'node:path'
import { parseFrontmatter } from './contracts.mjs'

function toPosix (p) {
  return String(p || '').split(path.sep).join('/')
}

export function normalizeWikiRelPath (raw) {
  const cleaned = toPosix(String(raw || '').trim())
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.md$/i, '')
  if (!cleaned || cleaned.includes('..')) return ''
  return cleaned
}

function extractFirstHeading (body) {
  const m = String(body || '').match(/^#\s+(.+)$/m)
  return m ? m[1].trim() : ''
}

function extractExcerpt (body, meta) {
  if (meta?.description) return String(meta.description).trim()
  const lines = String(body || '')
    .replace(/^#+\s+.*$/gm, '')
    .replace(/^>\s*\*\*30\s*秒结论卡\*\*/gm, '')
    .split(/\r?\n/)
    .map(l => l.replace(/^>\s*/, '').replace(/\*\*/g, '').replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, t, l2) => l2 || t).trim())
    .filter(l => l.length >= 16 && !l.startsWith('---') && !l.startsWith('|'))
  return (lines[0] || '').slice(0, 140)
}

function extractWikilinks (body) {
  // Strip fenced code blocks before scanning [[...]]
  const cleaned = String(body || '').replace(/```[\s\S]*?```/g, '')
  const links = []
  const lines = cleaned.split(/\r?\n/)
  for (const line of lines) {
    for (const m of line.matchAll(/\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]+))?\]\]/g)) {
      links.push({
        rawTarget: m[1].trim(),
        anchor: (m[2] || '').trim(),
        label: (m[3] || '').trim(),
        snippet: line.replace(/\s+/g, ' ').trim().slice(0, 160)
      })
    }
  }
  return links
}

export function scanWikiTree (wikiDir) {
  const rootWiki = path.join(wikiDir, 'wiki')
  const pagesByPath = new Map()
  const slugLookup = new Map() // normalized key -> relPath
  let totalFolders = 0

  if (!fs.existsSync(rootWiki)) {
    return { tree: [], pages: [], pagesByPath, slugLookup, totalPages: 0, totalFolders: 0 }
  }

  function readPageFile (absFile, relFilePosix) {
    const relPath = relFilePosix.replace(/\.md$/i, '')
    const raw = fs.readFileSync(absFile, 'utf8')
    const { meta, body } = parseFrontmatter(raw)
    const stat = fs.statSync(absFile)
    const baseName = path.posix.basename(relPath)
    const dirName = path.posix.dirname(relPath)
    const folder = dirName === '.' ? '' : dirName
    const isIndex = baseName.toLowerCase() === '_index' || baseName.toLowerCase() === 'readme'
    const fallbackTitle = isIndex ? (folder ? path.posix.basename(folder) : 'Wiki 首页') : baseName
    const title = String(meta.title || extractFirstHeading(body) || fallbackTitle).trim()
    const order = Number.isFinite(Number(meta.order)) ? Number(meta.order) : 999
    const tags = Array.isArray(meta.tags) ? meta.tags.map(String) : []
    const updatedAt = String(meta.updated || meta.compiled_at || stat.mtime.toISOString().slice(0, 10))

    const page = {
      path: relPath,
      folder,
      baseName,
      isIndex,
      title,
      description: String(meta.description || '').trim(),
      excerpt: extractExcerpt(body, meta),
      order,
      tags,
      updatedAt,
      meta,
      body,
      raw,
      absFile,
      rawLinks: extractWikilinks(body)
    }

    pagesByPath.set(relPath, page)
    // Register lookup aliases (exact relPath takes highest priority)
    slugLookup.set(relPath.toLowerCase(), relPath)
    if (isIndex && folder) {
      slugLookup.set(folder.toLowerCase(), relPath)
      const folderBase = path.posix.basename(folder).toLowerCase()
      if (!slugLookup.has(folderBase)) slugLookup.set(folderBase, relPath)
    }
    if (!isIndex && !slugLookup.has(baseName.toLowerCase())) {
      slugLookup.set(baseName.toLowerCase(), relPath)
    }
    if (!slugLookup.has(title.toLowerCase())) {
      slugLookup.set(title.toLowerCase(), relPath)
    }
    return page
  }

  function walkDir (absDir, relDirPosix) {
    const entries = fs.readdirSync(absDir, { withFileTypes: true })
    const folderNodes = []
    const pageNodes = []

    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue
      const absChild = path.join(absDir, ent.name)
      const relChild = relDirPosix ? `${relDirPosix}/${ent.name}` : ent.name

      if (ent.isDirectory()) {
        totalFolders++
        const subEntries = fs.readdirSync(absChild, { withFileTypes: true })
        const indexEnt = subEntries.find(e => e.isFile() && /^(_index|readme)\.md$/i.test(e.name))
        let indexPage = null
        if (indexEnt) {
          indexPage = readPageFile(path.join(absChild, indexEnt.name), `${relChild}/${indexEnt.name}`)
        }
        const children = walkDir(absChild, relChild)
        folderNodes.push({
          type: 'folder',
          path: relChild,
          indexPath: indexPage ? indexPage.path : '',
          title: indexPage ? indexPage.title : ent.name,
          description: indexPage ? indexPage.description : '',
          order: indexPage ? indexPage.order : 999,
          pageCount: (indexPage ? 1 : 0) + countPages(children),
          children
        })
      } else if (ent.isFile() && ent.name.endsWith('.md')) {
        // Skip folder index files because the parent folder node represents them
        if (relDirPosix && /^(_index|readme)\.md$/i.test(ent.name)) continue
        const page = readPageFile(absChild, relChild)
        pageNodes.push({
          type: 'page',
          path: page.path,
          title: page.title,
          description: page.description,
          order: page.order,
          updatedAt: page.updatedAt,
          tags: page.tags
        })
      }
    }

    const byOrderThenTitle = (a, b) => (a.order - b.order) || a.title.localeCompare(b.title, 'zh-Hans-CN')
    folderNodes.sort(byOrderThenTitle)
    pageNodes.sort(byOrderThenTitle)
    return [...folderNodes, ...pageNodes]
  }

  function countPages (nodes) {
    let n = 0
    for (const node of nodes) {
      if (node.type === 'page') n += 1
      else n += (node.pageCount || 0)
    }
    return n
  }

  const tree = walkDir(rootWiki, '')
  const pages = [...pagesByPath.values()]

  // Collect known source card IDs for [[sourceId]] / [[sources/sourceId]] resolution
  const knownSourceIds = new Set()
  for (const sub of ['cards', 'sources']) {
    const dir = path.join(wikiDir, sub)
    if (!fs.existsSync(dir)) continue
    for (const f of fs.readdirSync(dir)) {
      if (sub === 'cards' && f.endsWith('.json')) knownSourceIds.add(f.slice(0, -5))
      if (sub === 'sources' && f.endsWith('.md')) knownSourceIds.add(f.slice(0, -3))
    }
  }

  // Compute resolved outbound links + backlinks graph across all wiki pages
  const backlinksByPath = new Map()
  const outboundByPath = new Map()

  for (const page of pages) {
    const resolved = []
    for (const link of page.rawLinks) {
      const targetClean = link.rawTarget.replace(/^\.\//, '').replace(/\.md$/i, '')
      const sourceIdMatch = targetClean.replace(/^(?:\.\.\/)*sources\//, '')
      if (knownSourceIds.has(sourceIdMatch)) {
        resolved.push({
          kind: 'source',
          rawTarget: link.rawTarget,
          target: sourceIdMatch,
          label: link.label || sourceIdMatch
        })
        continue
      }

      // Try relative path from current folder first, then global slugLookup
      const relCandidate = page.folder ? `${page.folder}/${targetClean}`.toLowerCase() : targetClean.toLowerCase()
      const hit = slugLookup.get(relCandidate) || slugLookup.get(targetClean.toLowerCase()) || slugLookup.get(path.posix.basename(targetClean).toLowerCase())
      if (hit) {
        const targetPage = pagesByPath.get(hit)
        resolved.push({
          kind: 'wiki',
          rawTarget: link.rawTarget,
          target: hit,
          label: link.label || targetPage?.title || hit
        })
        if (hit !== page.path) {
          if (!backlinksByPath.has(hit)) backlinksByPath.set(hit, [])
          const list = backlinksByPath.get(hit)
          if (!list.some(b => b.fromPath === page.path)) {
            list.push({
              fromPath: page.path,
              fromTitle: page.title,
              snippet: link.snippet
            })
          }
        }
      } else {
        resolved.push({
          kind: 'missing',
          rawTarget: link.rawTarget,
          target: targetClean,
          label: link.label || targetClean
        })
      }
    }
    outboundByPath.set(page.path, resolved)
  }

  return {
    tree,
    pages,
    pagesByPath,
    slugLookup,
    backlinksByPath,
    outboundByPath,
    knownSourceIds,
    totalPages: pages.length,
    totalFolders
  }
}

export function buildBreadcrumbs (relPath, scan) {
  const parts = relPath.split('/')
  const crumbs = [{ title: 'Wiki', path: '' }]
  let acc = ''
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    const isLast = i === parts.length - 1
    if (isLast && /^(_index|readme)$/i.test(part)) break
    acc = acc ? `${acc}/${part}` : part
    const folderIndex = scan.pagesByPath.get(`${acc}/_index`) || scan.pagesByPath.get(`${acc}/README`)
    const exactPage = scan.pagesByPath.get(acc)
    if (isLast && exactPage) {
      crumbs.push({ title: exactPage.title, path: exactPage.path })
    } else if (folderIndex) {
      crumbs.push({ title: folderIndex.title, path: folderIndex.path })
    } else {
      crumbs.push({ title: part, path: '' })
    }
  }
  return crumbs
}

export function findFolderChildren (relPath, scan) {
  const page = scan.pagesByPath.get(relPath)
  if (!page || !page.isIndex || !page.folder) return []
  function findNode (nodes, targetFolder) {
    for (const n of nodes) {
      if (n.type === 'folder' && n.path === targetFolder) return n
      if (n.type === 'folder' && n.children) {
        const hit = findNode(n.children, targetFolder)
        if (hit) return hit
      }
    }
    return null
  }
  const folderNode = findNode(scan.tree, page.folder)
  if (!folderNode) return []
  return (folderNode.children || []).map(ch => {
    if (ch.type === 'folder') {
      const idxPage = ch.indexPath ? scan.pagesByPath.get(ch.indexPath) : null
      return {
        type: 'folder',
        path: ch.indexPath || ch.path,
        folderPath: ch.path,
        title: ch.title,
        excerpt: idxPage?.excerpt || ch.description || '',
        pageCount: ch.pageCount
      }
    }
    const p = scan.pagesByPath.get(ch.path)
    return {
      type: 'page',
      path: ch.path,
      title: ch.title,
      excerpt: p?.excerpt || ch.description || '',
      updatedAt: ch.updatedAt
    }
  })
}
