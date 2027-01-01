export type LiveBlockKind =
  | 'frontmatter'
  | 'heading'
  | 'code'
  | 'callout'
  | 'blockquote'
  | 'table'
  | 'list'
  | 'hr'
  | 'paragraph'
  | 'blank'

export interface LiveBlock {
  index: number
  kind: LiveBlockKind
  raw: string
  startLine: number
  endLine: number
  checkboxOffset: number
}

export interface ParsedLiveDocument {
  lineEnding: '\n' | '\r\n'
  blocks: LiveBlock[]
}

const CHECKBOX_LINE_RE = /^(?: {0,3}>[ \t]?)*[ \t]*[-*+][ \t]+\[[ xX]\](?:[ \t]+.*|[ \t]*)$/
const HEADING_RE = /^ {0,3}#{1,6}(?:[ \t]+.*|[ \t]*)$/
const HR_RE = /^ {0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/
const LIST_ITEM_RE = /^[ \t]*(?:[-*+][ \t]+|\d+\.[ \t]+)/
const CALLOUT_START_RE = /^ {0,3}>[ \t]*\[![A-Za-z0-9_-]+\]/
const QUOTE_RE = /^ {0,3}>/
const TABLE_SEP_RE = /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/

function matchFenceOpen(line: string): { char: '`' | '~'; count: number } | null {
  const m = line.match(/^ {0,3}(`{3,}|~{3,})/)
  if (!m) return null
  const seq = m[1]
  return { char: seq[0] as '`' | '~', count: seq.length }
}

function isFenceClose(line: string, fence: { char: '`' | '~'; count: number }): boolean {
  const re = new RegExp(`^ {0,3}${fence.char}{${fence.count},}[ \\t]*$`)
  return re.test(line)
}

function isTableStart(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false
  return lines[idx].includes('|') && TABLE_SEP_RE.test(lines[idx + 1])
}

export function countCheckboxesInBlock(raw: string, kind: LiveBlockKind): number {
  if (kind === 'frontmatter' || kind === 'code' || kind === 'blank' || kind === 'hr') {
    return 0
  }
  let count = 0
  let inFence: { char: '`' | '~'; count: number } | null = null
  for (const line of raw.split(/\r?\n/)) {
    const stripped = line.replace(/^(?: {0,3}>[ \t]?)+/, '')
    if (inFence) {
      if (isFenceClose(stripped, inFence)) inFence = null
      continue
    }
    const opened = matchFenceOpen(stripped)
    if (opened) {
      inFence = opened
      continue
    }
    if (CHECKBOX_LINE_RE.test(line)) {
      count++
    }
  }
  return count
}

export function parseLiveBlocks(raw: string): ParsedLiveDocument {
  const lineEnding: '\n' | '\r\n' = raw.includes('\r\n') ? '\r\n' : '\n'
  if (raw === '') {
    return { lineEnding, blocks: [] }
  }

  const lines = raw.split(/\r?\n/)
  const blocks: LiveBlock[] = []
  let i = 0
  let checkboxCursor = 0

  const pushBlock = (kind: LiveBlockKind, start: number, end: number) => {
    const blockRaw = lines.slice(start, end + 1).join(lineEnding)
    const offset = checkboxCursor
    checkboxCursor += countCheckboxesInBlock(blockRaw, kind)
    blocks.push({
      index: blocks.length,
      kind,
      raw: blockRaw,
      startLine: start,
      endLine: end,
      checkboxOffset: offset,
    })
  }

  // 1. Optional YAML frontmatter at line 0
  if (lines[0] === '---') {
    let closeIdx = -1
    for (let j = 1; j < lines.length; j++) {
      if (lines[j] === '---' || lines[j] === '...') {
        closeIdx = j
        break
      }
    }
    if (closeIdx > 0) {
      pushBlock('frontmatter', 0, closeIdx)
      i = closeIdx + 1
    }
  }

  while (i < lines.length) {
    const line = lines[i]

    // Blank line run
    if (line.trim() === '') {
      const start = i
      while (i + 1 < lines.length && lines[i + 1].trim() === '') {
        i++
      }
      pushBlock('blank', start, i)
      i++
      continue
    }

    // Fenced code block
    const fence = matchFenceOpen(line)
    if (fence) {
      const start = i
      i++
      while (i < lines.length && !isFenceClose(lines[i], fence)) {
        i++
      }
      const end = i < lines.length ? i : lines.length - 1
      pushBlock('code', start, end)
      i = end + 1
      continue
    }

    // Heading (single line)
    if (HEADING_RE.test(line)) {
      pushBlock('heading', i, i)
      i++
      continue
    }

    // Horizontal rule (single line)
    if (HR_RE.test(line)) {
      pushBlock('hr', i, i)
      i++
      continue
    }

    // Callout or blockquote
    if (QUOTE_RE.test(line)) {
      const start = i
      const kind: LiveBlockKind = CALLOUT_START_RE.test(line) ? 'callout' : 'blockquote'
      while (i + 1 < lines.length && QUOTE_RE.test(lines[i + 1])) {
        i++
      }
      pushBlock(kind, start, i)
      i++
      continue
    }

    // GFM table
    if (isTableStart(lines, i)) {
      const start = i
      i += 2
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        lines[i].includes('|')
      ) {
        i++
      }
      pushBlock('table', start, i - 1)
      continue
    }

    // List item (single line so every other list item stays rendered as Preview!)
    if (LIST_ITEM_RE.test(line)) {
      pushBlock('list', i, i)
      i++
      continue
    }

    // Paragraph (single line for Obsidian-style line-by-line Live Preview!)
    pushBlock('paragraph', i, i)
    i++
  }

  return { lineEnding, blocks }
}

export function joinLiveBlocks(blocks: LiveBlock[], lineEnding: '\n' | '\r\n'): string {
  if (blocks.length === 0) return ''
  return blocks.map((b) => b.raw).join(lineEnding)
}

export function updateBlockRaw(
  doc: ParsedLiveDocument,
  blockIndex: number,
  nextRaw: string
): string {
  const normalized = nextRaw.replace(/\r?\n/g, doc.lineEnding)
  const nextBlocks = doc.blocks.map((b) =>
    b.index === blockIndex ? { ...b, raw: normalized } : b
  )
  return joinLiveBlocks(nextBlocks, doc.lineEnding)
}

function escapeHlHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function highlightInlineSegment(text: string): string {
  let out = ''
  let i = 0
  const len = text.length

  while (i < len) {
    // 1. Inline code: `...`
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1)
      if (end > i + 1) {
        const inner = text.slice(i + 1, end)
        out += `<span class="obs-hl-code"><span class="obs-hl-syntax">\`</span>${escapeHlHtml(inner)}<span class="obs-hl-syntax">\`</span></span>`
        i = end + 1
        continue
      }
    }

    // 2. Wikilink: [[...]]
    if (text[i] === '[' && text[i + 1] === '[') {
      const end = text.indexOf(']]', i + 2)
      if (end > i + 2) {
        const inner = text.slice(i + 2, end)
        out += `<span class="obs-hl-wikilink"><span class="obs-hl-syntax">[[</span>${escapeHlHtml(inner)}<span class="obs-hl-syntax">]]</span></span>`
        i = end + 2
        continue
      }
    }

    // 3. Bold: **...**
    if (text[i] === '*' && text[i + 1] === '*') {
      const end = text.indexOf('**', i + 2)
      if (end > i + 2) {
        const inner = text.slice(i + 2, end)
        out += `<span class="obs-hl-bold"><span class="obs-hl-syntax">**</span>${escapeHlHtml(inner)}<span class="obs-hl-syntax">**</span></span>`
        i = end + 2
        continue
      }
    }

    // 4. Highlight: ==...==
    if (text[i] === '=' && text[i + 1] === '=') {
      const end = text.indexOf('==', i + 2)
      if (end > i + 2) {
        const inner = text.slice(i + 2, end)
        out += `<span class="obs-hl-mark"><span class="obs-hl-syntax">==</span>${escapeHlHtml(inner)}<span class="obs-hl-syntax">==</span></span>`
        i = end + 2
        continue
      }
    }

    // 5. Strikethrough: ~~...~~
    if (text[i] === '~' && text[i + 1] === '~') {
      const end = text.indexOf('~~', i + 2)
      if (end > i + 2) {
        const inner = text.slice(i + 2, end)
        out += `<span class="obs-hl-strike"><span class="obs-hl-syntax">~~</span>${escapeHlHtml(inner)}<span class="obs-hl-syntax">~~</span></span>`
        i = end + 2
        continue
      }
    }

    // 6. Italic: *...*
    if (text[i] === '*' && text[i + 1] !== '*' && text[i + 1] !== ' ') {
      const end = text.indexOf('*', i + 1)
      if (end > i + 1 && text[end - 1] !== ' ') {
        const inner = text.slice(i + 1, end)
        out += `<span class="obs-hl-italic"><span class="obs-hl-syntax">*</span>${escapeHlHtml(inner)}<span class="obs-hl-syntax">*</span></span>`
        i = end + 1
        continue
      }
    }

    // 7. Tag: #tag (preceded by start or whitespace)
    if (text[i] === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      const rest = text.slice(i)
      const m = rest.match(/^#[A-Za-z0-9_\-\uAC00-\uD7A3/]+/)
      if (m) {
        out += `<span class="obs-hl-tag">${escapeHlHtml(m[0])}</span>`
        i += m[0].length
        continue
      }
    }

    out += escapeHlHtml(text[i])
    i++
  }

  return out
}

/**
 * Produces syntax-highlighted HTML for the live-editing mirror layer while
 * preserving every single character 1:1 so the overlaid native textarea caret
 * stays pixel-aligned (including CJK / Korean IME composition).
 */
export function highlightLiveMarkdown(raw: string): string {
  const lines = raw.split('\n')
  const highlighted = lines.map((line) => {
    // Heading prefix: # .. ######
    const hMatch = line.match(/^( {0,3}#{1,6}[ \t]+)(.*)$/)
    if (hMatch) {
      return `<span class="obs-hl-syntax">${escapeHlHtml(hMatch[1])}</span>${highlightInlineSegment(hMatch[2])}`
    }

    // Callout / blockquote prefix
    const qMatch = line.match(/^((?: {0,3}>[ \t]?)+)(.*)$/)
    if (qMatch) {
      const calloutTag = qMatch[2].match(/^(\[![A-Za-z0-9_-]+\])(.*)$/)
      if (calloutTag) {
        return `<span class="obs-hl-syntax">${escapeHlHtml(qMatch[1])}</span><span class="obs-hl-callout">${escapeHlHtml(calloutTag[1])}</span>${highlightInlineSegment(calloutTag[2])}`
      }
      return `<span class="obs-hl-syntax">${escapeHlHtml(qMatch[1])}</span><span class="obs-hl-quote">${highlightInlineSegment(qMatch[2])}</span>`
    }

    // Task checkbox list item
    const taskMatch = line.match(/^([ \t]*[-*+][ \t]+)(\[[ xX]\])([ \t]*)(.*)$/)
    if (taskMatch) {
      const checked = taskMatch[2].toLowerCase() === '[x]'
      return `<span class="obs-hl-syntax">${escapeHlHtml(taskMatch[1])}</span><span class="obs-hl-checkbox">${escapeHlHtml(taskMatch[2])}</span>${escapeHlHtml(taskMatch[3])}<span class="${checked ? 'obs-hl-strike' : ''}">${highlightInlineSegment(taskMatch[4])}</span>`
    }

    // Bullet / ordered list item
    const listMatch = line.match(/^([ \t]*(?:[-*+]|\d+\.)[ \t]+)(.*)$/)
    if (listMatch) {
      return `<span class="obs-hl-list-marker">${escapeHlHtml(listMatch[1])}</span>${highlightInlineSegment(listMatch[2])}`
    }

    return highlightInlineSegment(line)
  })
  return highlighted.join('\n')
}
