import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as path from 'node:path'
import type {
  GraphEdge,
  GraphNode,
  NoteDocument,
  NoteSummary,
  SearchHit,
  VaultSnapshot,
  VaultTreeNode
} from './protocol.ts'

export type VaultErrorCode = 'invalid_params' | 'conflict' | 'action_failed'

export interface VaultError extends Error {
  code: VaultErrorCode
}

export function createVaultError(code: VaultErrorCode, message: string): VaultError {
  const err = new Error(message) as VaultError
  err.code = code
  return err
}

function toPosixPath(p: string): string {
  return p.split(path.sep).join('/')
}

function isMarkdownFile(fileName: string): boolean {
  return fileName.toLowerCase().endsWith('.md')
}

function stripMarkdownExt(name: string): string {
  return isMarkdownFile(name) ? name.slice(0, -3) : name
}

function isIgnoredEntry(name: string): boolean {
  return name.startsWith('.') || name === 'node_modules'
}

/**
 * Resolves a vault-relative path safely inside `vaultRoot`.
 * Rejects empty paths, null bytes, absolute paths, `..` traversal, and any path escaping `vaultRoot`.
 */
export function resolveSafeVaultPath(vaultRoot: string, relPath: string): string {
  if (typeof vaultRoot !== 'string' || vaultRoot.trim().length === 0) {
    throw createVaultError('invalid_params', 'Vault root path is required.')
  }
  if (typeof relPath !== 'string' || relPath.trim().length === 0) {
    throw createVaultError('invalid_params', 'Note path is required.')
  }
  if (relPath.includes('\0')) {
    throw createVaultError('invalid_params', 'Invalid null byte in path.')
  }

  const normalizedInput = relPath.replace(/\\/g, '/').trim()
  if (
    path.isAbsolute(relPath) ||
    normalizedInput.startsWith('/') ||
    /^[a-zA-Z]:/.test(normalizedInput)
  ) {
    throw createVaultError('invalid_params', `Absolute paths are not allowed: ${relPath}`)
  }

  const segments = normalizedInput.split('/')
  for (const seg of segments) {
    if (seg === '..') {
      throw createVaultError('invalid_params', `Path traversal is not allowed: ${relPath}`)
    }
  }

  const resolvedRoot = path.resolve(vaultRoot)
  const resolvedTarget = path.resolve(resolvedRoot, normalizedInput)
  const relative = path.relative(resolvedRoot, resolvedTarget)

  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw createVaultError('invalid_params', `Path escapes vault root: ${relPath}`)
  }

  return resolvedTarget
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function parseYamlScalar(raw: string): unknown {
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1)
  }
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false
  if (trimmed === 'null' || trimmed === '~') return null
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed)
    if (Number.isFinite(num)) return num
  }
  return trimmed
}

function parseInlineYamlArray(raw: string): unknown[] {
  const inner = raw.trim().slice(1, -1).trim()
  if (inner === '') return []

  const items: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]
    if (quote) {
      if (ch === quote && inner[i - 1] !== '\\') {
        quote = null
      }
      current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
    } else if (ch === ',') {
      items.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  if (current.length > 0) {
    items.push(current)
  }

  return items
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .map((item) => parseYamlScalar(item))
}

/**
 * Lightweight YAML frontmatter parser supporting `key: value`, inline arrays `[a, b]`,
 * and multiline `- item` lists.
 */
export function parseFrontmatter(raw: string): {
  frontmatter: Record<string, unknown>
  body: string
} {
  const text = raw.startsWith('\uFEFF') ? raw.slice(1) : raw
  const openMatch = /^---[ \t]*\r?\n/.exec(text)
  if (!openMatch) {
    return { frontmatter: {}, body: raw }
  }

  const afterOpen = text.slice(openMatch[0].length)
  const lines = afterOpen.split(/\r?\n/)
  let closeIndex = -1
  for (let i = 0; i < lines.length; i++) {
    if (/^(?:---|\.\.\.)[ \t]*$/.test(lines[i])) {
      closeIndex = i
      break
    }
  }

  if (closeIndex === -1) {
    return { frontmatter: {}, body: raw }
  }

  const fmLines = lines.slice(0, closeIndex)
  const body = lines.slice(closeIndex + 1).join('\n')
  const frontmatter: Record<string, unknown> = {}

  let currentListKey: string | null = null

  for (const line of fmLines) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) {
      continue
    }

    const listItemMatch = /^\s*-\s+(.*)$/.exec(line)
    if (listItemMatch && currentListKey !== null) {
      const target = frontmatter[currentListKey]
      const list = Array.isArray(target) ? target : []
      list.push(parseYamlScalar(listItemMatch[1]))
      frontmatter[currentListKey] = list
      continue
    }

    const kvMatch = /^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$/.exec(line)
    if (!kvMatch) {
      currentListKey = null
      continue
    }

    const key = kvMatch[1]
    const rawValue = kvMatch[2].trim()

    if (rawValue === '') {
      frontmatter[key] = []
      currentListKey = key
    } else if (rawValue.startsWith('[') && rawValue.endsWith(']')) {
      frontmatter[key] = parseInlineYamlArray(rawValue)
      currentListKey = null
    } else {
      frontmatter[key] = parseYamlScalar(rawValue)
      currentListKey = null
    }
  }

  return { frontmatter, body }
}

/**
 * Strips fenced code blocks (``` or ~~~) so inline parsers ignore code samples.
 */
function stripFencedCodeBlocks(body: string): string {
  const lines = body.split(/\r?\n/)
  const out: string[] = []
  let activeFenceChar: '`' | '~' | null = null
  let activeFenceLen = 0

  for (const line of lines) {
    if (activeFenceChar === null) {
      const open = /^\s*(`{3,}|~{3,})/.exec(line)
      if (open) {
        activeFenceChar = open[1][0] as '`' | '~'
        activeFenceLen = open[1].length
        continue
      }
      out.push(line)
    } else {
      const close = new RegExp(`^\\s*${activeFenceChar}{${activeFenceLen},}\\s*$`)
      if (close.test(line)) {
        activeFenceChar = null
        activeFenceLen = 0
      }
    }
  }

  return out.join('\n')
}

function normalizeTag(raw: string): string | null {
  const cleaned = unquoteYamlScalar(raw).trim().replace(/^#+/, '').trim()
  if (cleaned.length === 0) return null
  if (/^\d+$/.test(cleaned)) return null
  return cleaned
}

/**
 * Merges frontmatter `tags` and inline `#tag`s (ignoring `#` inside fenced code blocks and URLs),
 * deduplicated and normalized without leading `#`.
 */
export function extractTags(frontmatter: Record<string, unknown>, body: string): string[] {
  const tags: string[] = []
  const seenLower = new Set<string>()

  const addTag = (candidate: string) => {
    const normalized = normalizeTag(candidate)
    if (!normalized) return
    const key = normalized.toLowerCase()
    if (!seenLower.has(key)) {
      seenLower.add(key)
      tags.push(normalized)
    }
  }

  const fmTags = frontmatter.tags ?? frontmatter.tag
  if (Array.isArray(fmTags)) {
    for (const item of fmTags) {
      if (typeof item === 'string') {
        for (const part of item.split(/[,\s]+/)) {
          if (part) addTag(part)
        }
      } else if (typeof item === 'number') {
        addTag(String(item))
      }
    }
  } else if (typeof fmTags === 'string') {
    for (const part of fmTags.split(/[,\s]+/)) {
      if (part) addTag(part)
    }
  }

  let cleanedBody = stripFencedCodeBlocks(body)
  // Ignore inline code spans on a single line.
  cleanedBody = cleanedBody.replace(/`[^`\n]+`/g, ' ')
  // Ignore markdown link targets like [text](https://example.com#frag) or [text](note.md#sec).
  cleanedBody = cleanedBody.replace(/\]\([^)\n]+\)/g, ']()')
  // Ignore bare URLs like https://example.com/page#anchor.
  cleanedBody = cleanedBody.replace(/\bhttps?:\/\/\S+/gi, ' ')

  const tagRegex = /(?:^|[\s(])#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu
  let match: RegExpExecArray | null
  while ((match = tagRegex.exec(cleanedBody)) !== null) {
    const rawTag = match[1].replace(/[/-]+$/, '')
    if (rawTag.length > 0 && /[\p{L}_/-]/u.test(rawTag)) {
      addTag(rawTag)
    }
  }

  return tags
}

/**
 * Extracts wikilink targets from `[[Target]]`, `[[Target|Alias]]`, `[[Target#Heading]]`,
 * and `[[folder/Target]]`, ignoring fenced code blocks.
 */
export function extractWikiLinks(body: string): string[] {
  const cleaned = stripFencedCodeBlocks(body)
  const links: string[] = []
  const seen = new Set<string>()

  const wikiRegex = /(?<!!)\[\[([^\[\]\r\n]+)\]\]/g
  let match: RegExpExecArray | null
  while ((match = wikiRegex.exec(cleaned)) !== null) {
    let target = match[1]
    const pipeIdx = target.indexOf('|')
    if (pipeIdx !== -1) {
      target = target.slice(0, pipeIdx)
    }
    const hashIdx = target.indexOf('#')
    if (hashIdx !== -1) {
      target = target.slice(0, hashIdx)
    }
    target = target.replace(/\\/g, '/').trim().replace(/^\/+/, '')
    if (isMarkdownFile(target)) {
      target = target.slice(0, -3)
    }
    if (target.length === 0) continue

    const key = target.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      links.push(target)
    }
  }

  return links
}

interface RawScannedNote {
  path: string
  name: string
  title: string
  folder: string
  content: string
  body: string
  frontmatter: Record<string, unknown>
  tags: string[]
  rawLinks: string[]
  updatedAt: number
  size: number
}

function compareTreeNodes(a: VaultTreeNode, b: VaultTreeNode): number {
  if (a.kind !== b.kind) {
    return a.kind === 'folder' ? -1 : 1
  }
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
}

function deriveTitle(frontmatter: Record<string, unknown>, baseName: string): string {
  if (typeof frontmatter.title === 'string' && frontmatter.title.trim().length > 0) {
    return frontmatter.title.trim()
  }
  return baseName
}

async function walkVaultDir(
  vaultRoot: string,
  currentAbsDir: string,
  currentRelDir: string,
  notesOut: RawScannedNote[]
): Promise<VaultTreeNode[]> {
  let entries: fs.Dirent[]
  try {
    entries = await fsp.readdir(currentAbsDir, { withFileTypes: true })
  } catch {
    return []
  }

  const children: VaultTreeNode[] = []

  for (const entry of entries) {
    if (isIgnoredEntry(entry.name)) continue

    const entryAbs = path.join(currentAbsDir, entry.name)
    const entryRel = currentRelDir ? `${currentRelDir}/${entry.name}` : entry.name

    if (entry.isDirectory()) {
      const subChildren = await walkVaultDir(vaultRoot, entryAbs, entryRel, notesOut)
      children.push({
        name: entry.name,
        path: entryRel,
        kind: 'folder',
        children: subChildren
      })
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.base')) {
      children.push({
        name: entry.name.replace(/\.base$/i, ''),
        path: entryRel,
        kind: 'base'
      })
    } else if (entry.isFile() && isMarkdownFile(entry.name)) {
      try {
        const [content, stat] = await Promise.all([
          fsp.readFile(entryAbs, 'utf8'),
          fsp.stat(entryAbs)
        ])
        const baseName = stripMarkdownExt(entry.name)
        const { frontmatter, body } = parseFrontmatter(content)
        const title = deriveTitle(frontmatter, baseName)
        const tags = extractTags(frontmatter, body)
        const rawLinks = extractWikiLinks(body)

        notesOut.push({
          path: entryRel,
          name: baseName,
          title,
          folder: currentRelDir,
          content,
          body,
          frontmatter,
          tags,
          rawLinks,
          updatedAt: Math.round(stat.mtimeMs),
          size: stat.size
        })

        children.push({
          name: baseName,
          path: entryRel,
          kind: 'note'
        })
      } catch {
        // Skip unreadable files gracefully.
      }
    }
  }

  children.sort(compareTreeNodes)
  return children
}

interface ResolvedVaultData {
  snapshot: VaultSnapshot
  rawByPath: Map<string, RawScannedNote>
  summaryByPath: Map<string, NoteSummary>
}

async function scanVaultDetailed(vaultRoot: string): Promise<ResolvedVaultData> {
  const now = Date.now()
  const rawByPath = new Map<string, RawScannedNote>()
  const summaryByPath = new Map<string, NoteSummary>()

  let exists = false
  try {
    const stat = await fsp.stat(vaultRoot)
    exists = stat.isDirectory()
  } catch {
    exists = false
  }

  if (!exists) {
    return {
      snapshot: {
        vaultPath: vaultRoot,
        exists: false,
        tree: [],
        notes: [],
        graph: { nodes: [], edges: [] },
        tags: [],
        updatedAt: now
      },
      rawByPath,
      summaryByPath
    }
  }

  const rawNotes: RawScannedNote[] = []
  const tree = await walkVaultDir(vaultRoot, vaultRoot, '', rawNotes)
  rawNotes.sort((a, b) => a.path.localeCompare(b.path, undefined, { sensitivity: 'base' }))

  // Build resolution indices.
  const exactPathMap = new Map<string, string>() // relPath without .md -> relPath
  const lowerPathMap = new Map<string, string>() // lowercase relPath without .md -> relPath
  const baseNameMap = new Map<string, string[]>() // lowercase basename -> relPaths[]

  for (const note of rawNotes) {
    rawByPath.set(note.path, note)
    const noExt = stripMarkdownExt(note.path)
    exactPathMap.set(noExt, note.path)
    const noExtLower = noExt.toLowerCase()
    if (!lowerPathMap.has(noExtLower)) {
      lowerPathMap.set(noExtLower, note.path)
    }
    const baseLower = note.name.toLowerCase()
    const bucket = baseNameMap.get(baseLower) ?? []
    bucket.push(note.path)
    baseNameMap.set(baseLower, bucket)
  }

  const resolveLinkTarget = (sourceNote: RawScannedNote, rawTarget: string): string | null => {
    const exact = exactPathMap.get(rawTarget)
    if (exact) return exact

    const lower = lowerPathMap.get(rawTarget.toLowerCase())
    if (lower) return lower

    const baseCandidates = baseNameMap.get(rawTarget.toLowerCase())
    if (baseCandidates && baseCandidates.length > 0) {
      if (baseCandidates.length === 1) return baseCandidates[0]
      // Prefer a note in the same folder if there are duplicate basenames.
      const sameFolder = baseCandidates.find((candidatePath) => {
        const dir = path.posix.dirname(candidatePath)
        return (dir === '.' ? '' : dir) === sourceNote.folder
      })
      return sameFolder ?? baseCandidates[0]
    }

    return null
  }

  const backlinksMap = new Map<string, Set<string>>()
  const outgoingMap = new Map<string, string[]>()
  const unresolvedNodes = new Map<string, GraphNode>()
  const unresolvedCanonicalId = new Map<string, string>() // lowercase target -> canonical unresolved id
  const edgeSet = new Set<string>()
  const edges: GraphEdge[] = []
  const degreeMap = new Map<string, number>()

  for (const note of rawNotes) {
    backlinksMap.set(note.path, new Set())
    degreeMap.set(note.path, 0)
  }

  for (const note of rawNotes) {
    const resolvedOutgoing: string[] = []
    const seenOutgoing = new Set<string>()

    for (const rawTarget of note.rawLinks) {
      const resolvedPath = resolveLinkTarget(note, rawTarget)
      let targetId: string

      if (resolvedPath !== null) {
        if (resolvedPath === note.path) continue
        targetId = resolvedPath
        backlinksMap.get(resolvedPath)?.add(note.path)
      } else {
        const targetLower = rawTarget.toLowerCase()
        let canonical = unresolvedCanonicalId.get(targetLower)
        if (!canonical) {
          canonical = rawTarget
          unresolvedCanonicalId.set(targetLower, canonical)
          const slashIdx = canonical.lastIndexOf('/')
          const label = slashIdx === -1 ? canonical : canonical.slice(slashIdx + 1)
          const folder = slashIdx === -1 ? '' : canonical.slice(0, slashIdx)
          unresolvedNodes.set(canonical, {
            id: canonical,
            label,
            folder,
            tags: [],
            degree: 0,
            unresolved: true
          })
          degreeMap.set(canonical, 0)
        }
        targetId = canonical
      }

      if (!seenOutgoing.has(targetId)) {
        seenOutgoing.add(targetId)
        resolvedOutgoing.push(targetId)
      }

      const edgeKey = `${note.path}\0${targetId}`
      if (!edgeSet.has(edgeKey)) {
        edgeSet.add(edgeKey)
        edges.push({ source: note.path, target: targetId })
        degreeMap.set(note.path, (degreeMap.get(note.path) ?? 0) + 1)
        degreeMap.set(targetId, (degreeMap.get(targetId) ?? 0) + 1)
      }
    }

    outgoingMap.set(note.path, resolvedOutgoing)
  }

  const tagCounts = new Map<string, { tag: string; count: number }>()
  const notes: NoteSummary[] = []
  const graphNodes: GraphNode[] = []

  for (const note of rawNotes) {
    const backlinks = Array.from(backlinksMap.get(note.path) ?? []).sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: 'base' })
    )
    const outgoingLinks = outgoingMap.get(note.path) ?? []

    const summary: NoteSummary = {
      path: note.path,
      name: note.name,
      title: note.title,
      folder: note.folder,
      tags: note.tags,
      outgoingLinks,
      backlinks,
      updatedAt: note.updatedAt,
      size: note.size
    }
    notes.push(summary)
    summaryByPath.set(note.path, summary)

    graphNodes.push({
      id: note.path,
      label: note.title,
      folder: note.folder,
      tags: note.tags,
      degree: degreeMap.get(note.path) ?? 0
    })

    for (const tag of note.tags) {
      const key = tag.toLowerCase()
      const existing = tagCounts.get(key)
      if (existing) {
        existing.count += 1
      } else {
        tagCounts.set(key, { tag, count: 1 })
      }
    }
  }

  for (const unresolved of unresolvedNodes.values()) {
    unresolved.degree = degreeMap.get(unresolved.id) ?? 0
    graphNodes.push(unresolved)
  }

  const tags = Array.from(tagCounts.values()).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count
    return a.tag.localeCompare(b.tag, undefined, { sensitivity: 'base' })
  })

  return {
    snapshot: {
      vaultPath: vaultRoot,
      exists: true,
      tree,
      notes,
      graph: {
        nodes: graphNodes,
        edges
      },
      tags,
      updatedAt: now
    },
    rawByPath,
    summaryByPath
  }
}

export async function scanVault(vaultRoot: string): Promise<VaultSnapshot> {
  const { snapshot } = await scanVaultDetailed(vaultRoot)
  return snapshot
}

export async function readNote(vaultRoot: string, relPath: string): Promise<NoteDocument> {
  const absPath = resolveSafeVaultPath(vaultRoot, relPath)
  const canonicalRel = toPosixPath(path.relative(path.resolve(vaultRoot), absPath))

  let content: string
  let stat: fs.Stats
  try {
    ;[content, stat] = await Promise.all([fsp.readFile(absPath, 'utf8'), fsp.stat(absPath)])
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      throw createVaultError('invalid_params', `Note not found: ${canonicalRel}`)
    }
    throw createVaultError('action_failed', `Failed to read note: ${canonicalRel}`)
  }

  const baseName = stripMarkdownExt(path.basename(absPath))
  const { frontmatter, body } = parseFrontmatter(content)
  const title = deriveTitle(frontmatter, baseName)
  const tags = extractTags(frontmatter, body)

  // Compute resolved outgoingLinks and backlinks from the current vault index.
  const { summaryByPath } = await scanVaultDetailed(vaultRoot)
  const summary = summaryByPath.get(canonicalRel)

  return {
    path: canonicalRel,
    name: baseName,
    title,
    content,
    frontmatter,
    tags,
    outgoingLinks: summary ? summary.outgoingLinks : extractWikiLinks(body),
    backlinks: summary ? summary.backlinks : [],
    updatedAt: Math.round(stat.mtimeMs)
  }
}

export async function writeNote(
  vaultRoot: string,
  relPath: string,
  content: string
): Promise<{ ok: true; updatedAt: number }> {
  const absPath = resolveSafeVaultPath(vaultRoot, relPath)
  await fsp.mkdir(path.dirname(absPath), { recursive: true })
  await fsp.writeFile(absPath, content, 'utf8')
  const stat = await fsp.stat(absPath)
  return { ok: true, updatedAt: Math.round(stat.mtimeMs) }
}

export async function createNote(
  vaultRoot: string,
  relPath: string,
  content?: string
): Promise<NoteDocument> {
  if (typeof relPath !== 'string' || relPath.trim().length === 0) {
    throw createVaultError('invalid_params', 'Note path is required.')
  }
  const trimmed = relPath.trim()
  const withExt = isMarkdownFile(trimmed) ? trimmed : `${trimmed}.md`
  const absPath = resolveSafeVaultPath(vaultRoot, withExt)
  const canonicalRel = toPosixPath(path.relative(path.resolve(vaultRoot), absPath))

  await fsp.mkdir(path.dirname(absPath), { recursive: true })
  try {
    await fsp.writeFile(absPath, content ?? '', { encoding: 'utf8', flag: 'wx' })
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EEXIST') {
      throw createVaultError('conflict', `Note already exists: ${canonicalRel}`)
    }
    throw createVaultError('action_failed', `Failed to create note: ${canonicalRel}`)
  }

  return readNote(vaultRoot, canonicalRel)
}

export async function deleteNote(vaultRoot: string, relPath: string): Promise<{ ok: true }> {
  const absPath = resolveSafeVaultPath(vaultRoot, relPath)
  try {
    await fsp.unlink(absPath)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      throw createVaultError('invalid_params', `Note not found: ${relPath}`)
    }
    throw createVaultError('action_failed', `Failed to delete note: ${relPath}`)
  }
  return { ok: true }
}

function buildSnippet(text: string, queryLower: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  if (collapsed.length === 0) return ''
  const maxLen = 140

  if (queryLower.length === 0) {
    return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen).trimEnd()}...` : collapsed
  }

  const idx = collapsed.toLowerCase().indexOf(queryLower)
  if (idx === -1) {
    return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen).trimEnd()}...` : collapsed
  }

  const start = Math.max(0, idx - 45)
  const end = Math.min(collapsed.length, start + maxLen)
  const prefix = start > 0 ? '...' : ''
  const suffix = end < collapsed.length ? '...' : ''
  return `${prefix}${collapsed.slice(start, end).trim()}${suffix}`
}

export async function searchNotes(
  vaultRoot: string,
  query: string,
  tag?: string
): Promise<SearchHit[]> {
  const { rawByPath } = await scanVaultDetailed(vaultRoot)
  const q = (query ?? '').trim().toLowerCase()
  const tagFilter = tag ? tag.trim().replace(/^#+/, '').toLowerCase() : ''

  const hits: SearchHit[] = []

  for (const note of rawByPath.values()) {
    if (tagFilter.length > 0) {
      const hasTag = note.tags.some((t) => {
        const lower = t.toLowerCase()
        return lower === tagFilter || lower.startsWith(`${tagFilter}/`)
      })
      if (!hasTag) continue
    }

    if (q.length === 0) {
      hits.push({
        path: note.path,
        title: note.title,
        folder: note.folder,
        tags: note.tags,
        snippet: buildSnippet(note.body, ''),
        matchType: tagFilter.length > 0 ? 'tag' : 'title'
      })
      continue
    }

    if (
      note.title.toLowerCase().includes(q) ||
      note.name.toLowerCase().includes(q) ||
      note.path.toLowerCase().includes(q)
    ) {
      hits.push({
        path: note.path,
        title: note.title,
        folder: note.folder,
        tags: note.tags,
        snippet: buildSnippet(note.body, q),
        matchType: 'title'
      })
    } else if (note.tags.some((t) => t.toLowerCase().includes(q))) {
      hits.push({
        path: note.path,
        title: note.title,
        folder: note.folder,
        tags: note.tags,
        snippet: buildSnippet(note.body, q),
        matchType: 'tag'
      })
    } else if (note.content.toLowerCase().includes(q)) {
      hits.push({
        path: note.path,
        title: note.title,
        folder: note.folder,
        tags: note.tags,
        snippet: buildSnippet(note.body || note.content, q),
        matchType: 'content'
      })
    }
  }

  const rank: Record<SearchHit['matchType'], number> = {
    title: 0,
    tag: 1,
    content: 2
  }

  hits.sort((a, b) => {
    if (rank[a.matchType] !== rank[b.matchType]) {
      return rank[a.matchType] - rank[b.matchType]
    }
    return a.path.localeCompare(b.path, undefined, { sensitivity: 'base' })
  })

  return hits
}

export async function createFolder(
  vaultRoot: string,
  relPath: string
): Promise<{ ok: true; path: string }> {
  if (typeof relPath !== 'string' || relPath.trim().length === 0) {
    throw createVaultError('invalid_params', 'Folder path is required.')
  }
  const absPath = resolveSafeVaultPath(vaultRoot, relPath.trim())
  const canonicalRel = toPosixPath(path.relative(path.resolve(vaultRoot), absPath))
  await fsp.mkdir(absPath, { recursive: true })
  return { ok: true, path: canonicalRel }
}

export async function renameFolder(
  vaultRoot: string,
  oldRelPath: string,
  newRelPath: string
): Promise<{ ok: true; path: string }> {
  if (!oldRelPath?.trim() || !newRelPath?.trim()) {
    throw createVaultError('invalid_params', 'Both oldPath and newPath are required.')
  }
  const oldAbs = resolveSafeVaultPath(vaultRoot, oldRelPath.trim())
  const newAbs = resolveSafeVaultPath(vaultRoot, newRelPath.trim())
  if (oldAbs === newAbs) {
    return {
      ok: true,
      path: toPosixPath(path.relative(path.resolve(vaultRoot), newAbs))
    }
  }
  try {
    await fsp.stat(newAbs)
    throw createVaultError('conflict', `Target folder already exists: ${newRelPath}`)
  } catch (err) {
    if ((err as VaultError).code === 'conflict') throw err
  }
  await fsp.mkdir(path.dirname(newAbs), { recursive: true })
  await fsp.rename(oldAbs, newAbs)
  return {
    ok: true,
    path: toPosixPath(path.relative(path.resolve(vaultRoot), newAbs))
  }
}

export async function deleteFolder(
  vaultRoot: string,
  relPath: string
): Promise<{ ok: true }> {
  if (typeof relPath !== 'string' || relPath.trim().length === 0) {
    throw createVaultError('invalid_params', 'Folder path is required.')
  }
  const absPath = resolveSafeVaultPath(vaultRoot, relPath.trim())
  if (absPath === path.resolve(vaultRoot)) {
    throw createVaultError('invalid_params', 'Cannot delete vault root.')
  }
  await fsp.rm(absPath, { recursive: true, force: true })
  return { ok: true }
}

export async function readBase(
  vaultRoot: string,
  relPath: string
): Promise<{ path: string; name: string; content: string; updatedAt: number }> {
  const absPath = resolveSafeVaultPath(vaultRoot, relPath)
  const canonicalRel = toPosixPath(path.relative(path.resolve(vaultRoot), absPath))
  let content: string
  let stat: fs.Stats
  try {
    ;[content, stat] = await Promise.all([fsp.readFile(absPath, 'utf8'), fsp.stat(absPath)])
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      throw createVaultError('invalid_params', `Base not found: ${canonicalRel}`)
    }
    throw createVaultError('action_failed', `Failed to read base: ${canonicalRel}`)
  }
  return {
    path: canonicalRel,
    name: path.basename(absPath).replace(/\.base$/i, ''),
    content,
    updatedAt: Math.round(stat.mtimeMs)
  }
}

export async function writeBase(
  vaultRoot: string,
  relPath: string,
  content: string
): Promise<{ ok: true; updatedAt: number }> {
  const absPath = resolveSafeVaultPath(vaultRoot, relPath)
  await fsp.mkdir(path.dirname(absPath), { recursive: true })
  await fsp.writeFile(absPath, content, 'utf8')
  const stat = await fsp.stat(absPath)
  return { ok: true, updatedAt: Math.round(stat.mtimeMs) }
}

export async function createBase(
  vaultRoot: string,
  relPath: string,
  content?: string
): Promise<{ path: string; name: string; content: string; updatedAt: number }> {
  if (typeof relPath !== 'string' || relPath.trim().length === 0) {
    throw createVaultError('invalid_params', 'Base path is required.')
  }
  const trimmed = relPath.trim()
  const withExt = trimmed.toLowerCase().endsWith('.base') ? trimmed : `${trimmed}.base`
  const absPath = resolveSafeVaultPath(vaultRoot, withExt)
  const canonicalRel = toPosixPath(path.relative(path.resolve(vaultRoot), absPath))
  await fsp.mkdir(path.dirname(absPath), { recursive: true })
  try {
    await fsp.writeFile(absPath, content ?? '', { encoding: 'utf8', flag: 'wx' })
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EEXIST') {
      throw createVaultError('conflict', `Base already exists: ${canonicalRel}`)
    }
    throw createVaultError('action_failed', `Failed to create base: ${canonicalRel}`)
  }
  const stat = await fsp.stat(absPath)
  return {
    path: canonicalRel,
    name: path.basename(absPath).replace(/\.base$/i, ''),
    content: content ?? '',
    updatedAt: Math.round(stat.mtimeMs)
  }
}

export async function deleteBase(vaultRoot: string, relPath: string): Promise<{ ok: true }> {
  const absPath = resolveSafeVaultPath(vaultRoot, relPath)
  await fsp.rm(absPath, { force: true })
  return { ok: true }
}

function rewriteWikilinksInMarkdown(
  raw: string,
  oldRelNoExt: string,
  oldStem: string,
  newTarget: string
): { content: string; changed: boolean } {
  const oldRelLower = oldRelNoExt.toLowerCase()
  const oldStemLower = oldStem.toLowerCase()
  const lines = raw.split(/\r?\n/)
  const lineEnding = raw.includes('\r\n') ? '\r\n' : '\n'
  let inFence: { char: string; count: number } | null = null
  let changed = false

  const nextLines = lines.map((line) => {
    const trimmed = line.trimStart()
    if (inFence) {
      if (new RegExp(`^${inFence.char}{${inFence.count},}\\s*$`).test(trimmed)) {
        inFence = null
      }
      return line
    }
    const fenceOpen = trimmed.match(/^(`{3,}|~{3,})/)
    if (fenceOpen) {
      inFence = { char: fenceOpen[1][0], count: fenceOpen[1].length }
      return line
    }

    return line.replace(/\[\[([^\]\n]+)\]\]/g, (full, inner: string) => {
      const pipeIdx = inner.indexOf('|')
      const targetPart = pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner
      const aliasPart = pipeIdx >= 0 ? inner.slice(pipeIdx) : ''

      const hashIdx = targetPart.indexOf('#')
      const pathPart = (hashIdx >= 0 ? targetPart.slice(0, hashIdx) : targetPart).trim()
      const headingPart = hashIdx >= 0 ? targetPart.slice(hashIdx) : ''

      const cleanTarget = pathPart.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\.md$/i, '')
      const cleanLower = cleanTarget.toLowerCase()
      if (cleanLower === oldRelLower || cleanLower === oldStemLower) {
        changed = true
        return `[[${newTarget}${headingPart}${aliasPart}]]`
      }
      return full
    })
  })

  return { content: changed ? nextLines.join(lineEnding) : raw, changed }
}

export async function renameNote(
  vaultRoot: string,
  oldRelPath: string,
  newRelPath: string,
  updateLinks = true
): Promise<{ ok: true; path: string; updatedFiles: number }> {
  if (!oldRelPath?.trim() || !newRelPath?.trim()) {
    throw createVaultError('invalid_params', 'Both oldPath and newPath are required.')
  }
  const normalizedNew = isMarkdownFile(newRelPath.trim())
    ? newRelPath.trim()
    : `${newRelPath.trim()}.md`

  const oldAbs = resolveSafeVaultPath(vaultRoot, oldRelPath.trim())
  const newAbs = resolveSafeVaultPath(vaultRoot, normalizedNew)
  const canonicalOld = toPosixPath(path.relative(path.resolve(vaultRoot), oldAbs))
  const canonicalNew = toPosixPath(path.relative(path.resolve(vaultRoot), newAbs))

  if (oldAbs === newAbs) {
    return { ok: true, path: canonicalNew, updatedFiles: 0 }
  }

  try {
    await fsp.stat(newAbs)
    throw createVaultError('conflict', `Target note already exists: ${canonicalNew}`)
  } catch (err) {
    if ((err as VaultError).code === 'conflict') throw err
  }

  await fsp.mkdir(path.dirname(newAbs), { recursive: true })
  await fsp.rename(oldAbs, newAbs)

  let updatedFiles = 0
  if (updateLinks) {
    const oldNoExt = stripMarkdownExt(canonicalOld)
    const oldStem = stripMarkdownExt(path.basename(canonicalOld))
    const newTarget = stripMarkdownExt(canonicalNew)
    const { snapshot } = await scanVaultDetailed(vaultRoot)

    for (const note of snapshot.notes) {
      try {
        const noteAbs = resolveSafeVaultPath(vaultRoot, note.path)
        const raw = await fsp.readFile(noteAbs, 'utf8')
        const rewritten = rewriteWikilinksInMarkdown(raw, oldNoExt, oldStem, newTarget)
        if (rewritten.changed) {
          await fsp.writeFile(noteAbs, rewritten.content, 'utf8')
          updatedFiles++
        }
      } catch {
        // Skip unreadable files gracefully
      }
    }
  }

  return { ok: true, path: canonicalNew, updatedFiles }
}
