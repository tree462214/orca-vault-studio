// Zero-dependency Obsidian-flavored Markdown renderer & source checkbox toggler.
// Pure TypeScript ESM compatible with browser frames and Node tests.

export interface SplitFrontmatterResult {
  frontmatter: Record<string, string | string[]>
  body: string
}

export interface RenderMarkdownOptions {
  existingPaths?: Set<string>
}

export interface RenderMarkdownResult {
  frontmatterHtml: string
  bodyHtml: string
}

interface RenderContext {
  checkboxIndex: number
  headingSlugs: Map<string, number>
  resolvedLookup: ResolvedPathLookup | null
}

interface ResolvedPathLookup {
  fullPaths: Set<string>
  baseNames: Set<string>
}

const CALLOUT_TYPES = new Set([
  'note',
  'tip',
  'info',
  'warning',
  'important',
  'caution',
  'todo',
  'example',
])

const CALLOUT_LABELS: Record<string, string> = {
  note: 'Note',
  tip: 'Tip',
  info: 'Info',
  warning: 'Warning',
  important: 'Important',
  caution: 'Caution',
  todo: 'Todo',
  example: 'Example',
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function unescapeQuotes(value: string): string {
  const trimmed = value.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function parseInlineYamlArray(raw: string): string[] {
  const inner = raw.slice(1, -1).trim()
  if (!inner) return []

  const items: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]
    if (quote) {
      if (ch === '\\' && i + 1 < inner.length) {
        current += inner[i + 1]
        i++
      } else if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === ',') {
      const cleaned = unescapeQuotes(current)
      if (cleaned) items.push(cleaned)
      current = ''
    } else {
      current += ch
    }
  }
  const cleaned = unescapeQuotes(current)
  if (cleaned) items.push(cleaned)
  return items
}

function findFrontmatterRange(raw: string): {
  yamlLines: string[]
  bodyStartIndex: number
  endLineIndex: number
} | null {
  const match = raw.match(/^---[ \t]*\r?\n/)
  if (!match) return null

  let pos = match[0].length
  const yamlLines: string[] = []
  let lineIndex = 1

  while (pos <= raw.length) {
    const nlIndex = raw.indexOf('\n', pos)
    const hasNl = nlIndex !== -1
    const rawLine = hasNl ? raw.slice(pos, nlIndex) : raw.slice(pos)
    const cleanLine = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine

    if (/^(?:---|\.\.\.)[ \t]*$/.test(cleanLine)) {
      const bodyStartIndex = hasNl ? nlIndex + 1 : raw.length
      return { yamlLines, bodyStartIndex, endLineIndex: lineIndex }
    }

    yamlLines.push(cleanLine)
    if (!hasNl) break
    pos = nlIndex + 1
    lineIndex++
  }

  return null
}

export function splitFrontmatter(raw: string): SplitFrontmatterResult {
  const range = findFrontmatterRange(raw)
  if (!range) {
    return { frontmatter: {}, body: raw }
  }

  const frontmatter: Record<string, string | string[]> = {}
  const lines = range.yamlLines
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      i++
      continue
    }

    const kvMatch = line.match(/^([A-Za-z0-9_.-]+)[ \t]*:[ \t]*(.*)$/)
    if (!kvMatch) {
      i++
      continue
    }

    const key = kvMatch[1]
    const rawValue = kvMatch[2].trim()

    if (rawValue === '') {
      // Potential multi-line YAML list
      const listItems: string[] = []
      let j = i + 1
      while (j < lines.length) {
        const nextLine = lines[j]
        if (!nextLine.trim()) {
          j++
          continue
        }
        const itemMatch = nextLine.match(/^[ \t]*-[ \t]+(.*)$/)
        if (itemMatch) {
          const item = unescapeQuotes(itemMatch[1])
          if (item) listItems.push(item)
          j++
        } else if (/^[ \t]+/.test(nextLine)) {
          // Indented continuation or nested property — skip safely
          j++
        } else {
          break
        }
      }
      if (listItems.length > 0) {
        frontmatter[key] = listItems
      } else {
        frontmatter[key] = ''
      }
      i = j
      continue
    }

    if (rawValue.startsWith('[') && rawValue.endsWith(']')) {
      frontmatter[key] = parseInlineYamlArray(rawValue)
    } else {
      const scalar = unescapeQuotes(rawValue)
      const lowerKey = key.toLowerCase()
      if ((lowerKey === 'tags' || lowerKey === 'tag' || lowerKey === 'aliases') && scalar.includes(',')) {
        frontmatter[key] = scalar
          .split(',')
          .map((part) => unescapeQuotes(part))
          .filter(Boolean)
      } else {
        frontmatter[key] = scalar
      }
    }

    i++
  }

  return {
    frontmatter,
    body: raw.slice(range.bodyStartIndex),
  }
}

function normalizePathKey(pathStr: string): string {
  return pathStr
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\.md$/i, '')
    .toLowerCase()
}

function buildResolvedLookup(existingPaths?: Set<string>): ResolvedPathLookup | null {
  if (!existingPaths) return null
  const fullPaths = new Set<string>()
  const baseNames = new Set<string>()

  for (const p of existingPaths) {
    const normalized = normalizePathKey(p)
    if (!normalized) continue
    fullPaths.add(normalized)
    const slashIdx = normalized.lastIndexOf('/')
    const base = slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized
    if (base) baseNames.add(base)
  }

  return { fullPaths, baseNames }
}

function isWikilinkResolved(target: string, lookup: ResolvedPathLookup | null): boolean {
  if (!lookup) return true
  const normalized = normalizePathKey(target)
  if (!normalized) return true
  if (lookup.fullPaths.has(normalized)) return true
  if (!normalized.includes('/') && lookup.baseNames.has(normalized)) return true
  return false
}

function slugifyHeading(text: string, counts: Map<string, number>): string {
  const plain = text
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~=]/g, '')
    .trim()
    .toLowerCase()

  const base =
    plain
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'section'

  const prev = counts.get(base) ?? 0
  counts.set(base, prev + 1)
  return prev === 0 ? base : `${base}-${prev + 1}`
}

function sanitizeHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  // Strip ASCII control characters before inspecting scheme
  const cleaned = trimmed.replace(/[\u0000-\u001F\u007F]+/g, '')
  if (/^(https?:\/\/|mailto:)/i.test(cleaned)) {
    return cleaned
  }
  return null
}

function renderFrontmatterHtml(frontmatter: Record<string, string | string[]>): string {
  const entries = Object.entries(frontmatter)
  if (entries.length === 0) return ''

  const rows = entries
    .map(([key, value]) => {
      const lowerKey = key.toLowerCase()
      const escapedKey = escapeHtml(key)
      let valueHtml = ''

      if (lowerKey === 'tags' || lowerKey === 'tag') {
        const rawTags = Array.isArray(value)
          ? value
          : value
            ? value.split(/[\s,]+/).filter(Boolean)
            : []
        valueHtml = rawTags
          .map((t) => {
            const cleanTag = t.replace(/^#/, '').trim()
            if (!cleanTag) return ''
            const escapedTag = escapeHtml(cleanTag)
            return `<span class="os-tag" data-tag="${escapedTag}">#${escapedTag}</span>`
          })
          .filter(Boolean)
          .join(' ')
      } else if (Array.isArray(value)) {
        valueHtml = value
          .map((item) => `<span class="os-frontmatter-pill">${escapeHtml(item)}</span>`)
          .join(' ')
      } else {
        valueHtml = `<span class="os-frontmatter-text">${escapeHtml(value)}</span>`
      }

      return `<div class="os-frontmatter-row"><dt class="os-frontmatter-key">${escapedKey}</dt><dd class="os-frontmatter-value">${valueHtml}</dd></div>`
    })
    .join('')

  return `<div class="os-frontmatter"><div class="os-frontmatter-header">Properties</div><dl class="os-frontmatter-list">${rows}</dl></div>`
}

function renderInline(raw: string, ctx: RenderContext): string {
  const tokens: string[] = []
  const stash = (html: string): string => {
    const idx = tokens.length
    tokens.push(html)
    return `\u0000OS_TOK_${idx}\u0000`
  }

  // 1. Escape all user HTML first so every subsequent transform is XSS-safe.
  let text = escapeHtml(raw)

  // 2. Inline code (double-backtick then single-backtick)
  text = text.replace(/``([^`]+?)``/g, (_m, code: string) =>
    stash(`<code class="os-inline-code">${code.trim()}</code>`)
  )
  text = text.replace(/`([^`\n]+?)`/g, (_m, code: string) =>
    stash(`<code class="os-inline-code">${code}</code>`)
  )

  // 3. Wikilinks: [[Target]], [[Target|Alias]], [[Target#Heading]], [[Target#Heading|Alias]]
  text = text.replace(/\[\[([^\]\n]+?)\]\]/g, (_m, inner: string) => {
    const pipeIdx = inner.indexOf('|')
    const rawTargetPart = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim()
    const rawAlias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : ''

    const hashIdx = rawTargetPart.indexOf('#')
    const targetNote = (hashIdx >= 0 ? rawTargetPart.slice(0, hashIdx) : rawTargetPart).trim()
    const headingPart = hashIdx >= 0 ? rawTargetPart.slice(hashIdx + 1).trim() : ''

    // Unescape only to check path resolution (values are already HTML-escaped for output)
    const decodedTarget = targetNote
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')

    const resolved = isWikilinkResolved(decodedTarget, ctx.resolvedLookup)
    const displayText = rawAlias || (headingPart ? (targetNote ? `${targetNote}#${headingPart}` : `#${headingPart}`) : targetNote)
    const classes = resolved ? 'os-wikilink' : 'os-wikilink is-unresolved'
    const headingAttr = headingPart ? ` data-wikilink-heading="${headingPart}"` : ''

    return stash(
      `<a class="${classes}" data-wikilink="${targetNote}"${headingAttr} href="#">${displayText}</a>`
    )
  })

  // 4. Standard markdown links [label](url) (safe http/https/mailto only)
  text = text.replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, (_m, label: string, escapedUrl: string) => {
    const decodedUrl = escapedUrl
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
    const safeUrl = sanitizeHref(decodedUrl)
    const formattedLabel = applyBasicFormatting(label)
    if (!safeUrl) {
      return stash(`<span class="os-link-unsafe">${formattedLabel}</span>`)
    }
    return stash(
      `<a class="os-link" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${formattedLabel}</a>`
    )
  })

  // 5. Inline text formatting
  text = applyBasicFormatting(text)

  // 6. Obsidian inline #tags (must contain at least one letter/underscore; never matches &#39;)
  text = text.replace(
    /(^|[\s([{\u0000])#((?=[\p{L}\p{N}_/-]*[\p{L}_])[\p{L}\p{N}_/-]+)/gu,
    (_m, prefix: string, tag: string) =>
      `${prefix}${stash(`<span class="os-tag" data-tag="${tag}">#${tag}</span>`)}`
  )

  // 7. Restore placeholders (expand iteratively in case of nested tokens)
  let guard = 0
  while (text.includes('\u0000OS_TOK_') && guard < 8) {
    text = text.replace(/\u0000OS_TOK_(\d+)\u0000/g, (_m, idxStr: string) => tokens[Number(idxStr)] ?? '')
    guard++
  }

  return text
}

function applyBasicFormatting(text: string): string {
  // Highlight ==text==
  text = text.replace(/==(?=\S)(.+?)(?<=\S)==/g, '<mark class="os-highlight">$1</mark>')
  // Strikethrough ~~text~~
  text = text.replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '<del>$1</del>')
  // Bold + Italic ***text***
  text = text.replace(/\*\*\*(?=\S)(.+?)(?<=\S)\*\*\*/g, '<strong><em>$1</em></strong>')
  // Bold **text** or __text__
  text = text.replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '<strong>$1</strong>')
  text = text.replace(/(^|[^\p{L}\p{N}_])__(?=\S)(.+?)(?<=\S)__(?=[^\p{L}\p{N}_]|$)/gu, '$1<strong>$2</strong>')
  // Italic *text* or _text_
  text = text.replace(/\*(?=\S)(.+?)(?<=\S)\*/g, '<em>$1</em>')
  text = text.replace(/(^|[^\p{L}\p{N}_])_(?=\S)(.+?)(?<=\S)_(?=[^\p{L}\p{N}_]|$)/gu, '$1<em>$2</em>')
  return text
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1)

  const cells: string[] = []
  let current = ''
  let inCode = false

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (ch === '\\' && i + 1 < trimmed.length && trimmed[i + 1] === '|') {
      current += '|'
      i++
    } else if (ch === '`') {
      inCode = !inCode
      current += ch
    } else if (ch === '|' && !inCode) {
      cells.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  cells.push(current.trim())
  return cells
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('-')) return false
  return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/.test(trimmed)
}

function parseTableAlignments(separatorLine: string): Array<'left' | 'center' | 'right' | null> {
  return splitTableRow(separatorLine).map((cell) => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    if (left) return 'left'
    return null
  })
}

function isFenceOpen(line: string): { char: '`' | '~'; length: number; lang: string } | null {
  const match = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`~]*)?[ \t]*$/)
  if (!match) return null
  const fence = match[1]
  return {
    char: fence[0] as '`' | '~',
    length: fence.length,
    lang: (match[2] ?? '').trim(),
  }
}

function isFenceClose(line: string, char: '`' | '~', minLen: number): boolean {
  const trimmed = line.trim()
  if (trimmed.length < minLen) return false
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] !== char) return false
  }
  return true
}

function isHeadingLine(line: string): boolean {
  return /^ {0,3}#{1,6}[ \t]+\S/.test(line)
}

function isHrLine(line: string): boolean {
  return /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line)
}

function isBlockquoteLine(line: string): boolean {
  return /^ {0,3}>/.test(line)
}

interface ParsedListItem {
  indent: number
  kind: 'ul' | 'ol'
  isTask: boolean
  checked: boolean
  content: string
}

function parseListLine(line: string): ParsedListItem | null {
  const taskMatch = line.match(/^([ \t]*)[-*+][ \t]+\[([ xX])\](?:[ \t]+(.*)|[ \t]*)$/)
  if (taskMatch) {
    return {
      indent: taskMatch[1].replace(/\t/g, '  ').length,
      kind: 'ul',
      isTask: true,
      checked: taskMatch[2].toLowerCase() === 'x',
      content: taskMatch[3] ?? '',
    }
  }

  const bulletMatch = line.match(/^([ \t]*)[-*+][ \t]+(.*)$/)
  if (bulletMatch) {
    return {
      indent: bulletMatch[1].replace(/\t/g, '  ').length,
      kind: 'ul',
      isTask: false,
      checked: false,
      content: bulletMatch[2],
    }
  }

  const orderedMatch = line.match(/^([ \t]*)\d+\.[ \t]+(.*)$/)
  if (orderedMatch) {
    return {
      indent: orderedMatch[1].replace(/\t/g, '  ').length,
      kind: 'ol',
      isTask: false,
      checked: false,
      content: orderedMatch[2],
    }
  }

  return null
}

function renderListItems(items: ParsedListItem[], ctx: RenderContext): string {
  if (items.length === 0) return ''

  let idx = 0

  const buildLevel = (minIndent: number): string => {
    let html = ''
    while (idx < items.length && items[idx].indent >= minIndent) {
      const groupKind = items[idx].kind
      const groupIndent = items[idx].indent
      const groupParts: string[] = []
      let hasTask = false

      while (idx < items.length && items[idx].indent === groupIndent && items[idx].kind === groupKind) {
        const item = items[idx]
        idx++

        let itemBody = ''
        if (item.isTask) {
          hasTask = true
          const checkboxIdx = ctx.checkboxIndex++
          const checkedAttr = item.checked ? ' checked' : ''
          const checkedClass = item.checked ? ' is-checked' : ''
          itemBody = `<label class="os-task-label"><input type="checkbox" class="os-task-checkbox" data-checkbox-index="${checkboxIdx}"${checkedAttr} /><span class="os-task-text">${renderInline(item.content, ctx)}</span></label>`
          let nested = ''
          if (idx < items.length && items[idx].indent > groupIndent) {
            nested = buildLevel(items[idx].indent)
          }
          groupParts.push(`<li class="os-task-item${checkedClass}">${itemBody}${nested}</li>`)
        } else {
          itemBody = renderInline(item.content, ctx)
          let nested = ''
          if (idx < items.length && items[idx].indent > groupIndent) {
            nested = buildLevel(items[idx].indent)
          }
          groupParts.push(`<li>${itemBody}${nested}</li>`)
        }
      }

      const tag = groupKind === 'ol' ? 'ol' : 'ul'
      const cls =
        groupKind === 'ol'
          ? 'os-list os-ordered-list'
          : hasTask
            ? 'os-list os-task-list'
            : 'os-list'
      html += `<${tag} class="${cls}">${groupParts.join('')}</${tag}>`
    }
    return html
  }

  return buildLevel(items[0].indent)
}

function renderBlocks(markdown: string, ctx: RenderContext): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const blocks: string[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // Blank line
    if (!line.trim()) {
      i++
      continue
    }

    // Fenced code block
    const fence = isFenceOpen(line)
    if (fence) {
      const codeLines: string[] = []
      i++
      while (i < lines.length && !isFenceClose(lines[i], fence.char, fence.length)) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++ // consume closing fence

      const escapedCode = escapeHtml(codeLines.join('\n'))
      const escapedLang = escapeHtml(fence.lang)
      const langBadge = fence.lang
        ? `<div class="os-codeblock-header"><span class="os-codeblock-lang">${escapedLang}</span></div>`
        : ''
      const langClass = fence.lang ? ` class="language-${escapedLang}"` : ''
      blocks.push(
        `<div class="os-codeblock"${fence.lang ? ` data-lang="${escapedLang}"` : ''}>${langBadge}<pre><code${langClass}>${escapedCode}</code></pre></div>`
      )
      continue
    }

    // Heading h1-h6
    const headingMatch = line.match(/^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/)
    if (headingMatch) {
      const level = headingMatch[1].length
      const content = headingMatch[2]
      const slug = slugifyHeading(content, ctx.headingSlugs)
      const escapedSlug = escapeHtml(slug)
      blocks.push(
        `<h${level} id="${escapedSlug}" class="os-heading"><a class="os-heading-anchor" href="#${escapedSlug}" aria-hidden="true">#</a>${renderInline(content, ctx)}</h${level}>`
      )
      i++
      continue
    }

    // Horizontal rule
    if (isHrLine(line)) {
      blocks.push('<hr class="os-hr" />')
      i++
      continue
    }

    // Blockquote / Obsidian Callout
    if (isBlockquoteLine(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && isBlockquoteLine(lines[i])) {
        quoteLines.push(lines[i].replace(/^ {0,3}>[ \t]?/, ''))
        i++
      }

      const firstLine = quoteLines[0] ?? ''
      const calloutMatch = firstLine.match(/^\[!([A-Za-z0-9_-]+)\]([+-])?(?:[ \t]+(.*))?$/)
      if (calloutMatch) {
        const rawType = calloutMatch[1].toLowerCase()
        const normalizedType = CALLOUT_TYPES.has(rawType) ? rawType : rawType
        const customTitle = (calloutMatch[3] ?? '').trim()
        const defaultTitle =
          CALLOUT_LABELS[normalizedType] ??
          normalizedType.charAt(0).toUpperCase() + normalizedType.slice(1)
        const titleHtml = customTitle ? renderInline(customTitle, ctx) : escapeHtml(defaultTitle)
        const bodyMd = quoteLines.slice(1).join('\n')
        const innerHtml = bodyMd.trim() ? renderBlocks(bodyMd, ctx) : ''
        const safeType = escapeHtml(normalizedType)

        blocks.push(
          `<div class="os-callout os-callout-${safeType}" data-callout="${safeType}"><div class="os-callout-title">${titleHtml}</div>${innerHtml ? `<div class="os-callout-body">${innerHtml}</div>` : ''}</div>`
        )
      } else {
        const innerHtml = renderBlocks(quoteLines.join('\n'), ctx)
        blocks.push(`<blockquote class="os-blockquote">${innerHtml}</blockquote>`)
      }
      continue
    }

    // GFM Table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headers = splitTableRow(line)
      const alignments = parseTableAlignments(lines[i + 1])
      i += 2

      const bodyRows: string[][] = []
      while (i < lines.length) {
        const rowLine = lines[i]
        if (!rowLine.trim() || !rowLine.includes('|')) break
        if (isFenceOpen(rowLine) || isHeadingLine(rowLine) || isBlockquoteLine(rowLine)) break
        bodyRows.push(splitTableRow(rowLine))
        i++
      }

      const alignAttr = (colIdx: number): string => {
        const align = alignments[colIdx]
        return align ? ` style="text-align:${align}"` : ''
      }

      const theadHtml = `<thead><tr>${headers
        .map((cell, colIdx) => `<th${alignAttr(colIdx)}>${renderInline(cell, ctx)}</th>`)
        .join('')}</tr></thead>`

      const tbodyHtml =
        bodyRows.length > 0
          ? `<tbody>${bodyRows
              .map(
                (row) =>
                  `<tr>${headers
                    .map((_, colIdx) => `<td${alignAttr(colIdx)}>${renderInline(row[colIdx] ?? '', ctx)}</td>`)
                    .join('')}</tr>`
              )
              .join('')}</tbody>`
          : '<tbody></tbody>'

      blocks.push(`<div class="os-table-wrap"><table class="os-table">${theadHtml}${tbodyHtml}</table></div>`)
      continue
    }

    // Lists (task, bullet, ordered)
    const firstListItem = parseListLine(line)
    if (firstListItem) {
      const items: ParsedListItem[] = [firstListItem]
      i++
      while (i < lines.length) {
        const nextLine = lines[i]
        if (!nextLine.trim()) break
        const parsed = parseListLine(nextLine)
        if (!parsed) break
        items.push(parsed)
        i++
      }
      blocks.push(renderListItems(items, ctx))
      continue
    }

    // Paragraph
    const paraLines: string[] = [line]
    i++
    while (i < lines.length) {
      const nextLine = lines[i]
      if (!nextLine.trim()) break
      if (
        isFenceOpen(nextLine) ||
        isHeadingLine(nextLine) ||
        isHrLine(nextLine) ||
        isBlockquoteLine(nextLine) ||
        parseListLine(nextLine) !== null ||
        (nextLine.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]))
      ) {
        break
      }
      paraLines.push(nextLine)
      i++
    }

    const renderedPara = paraLines.map((pl) => renderInline(pl, ctx)).join('<br />')
    blocks.push(`<p>${renderedPara}</p>`)
  }

  return blocks.join('\n')
}

export function renderObsidianMarkdown(
  raw: string,
  options?: RenderMarkdownOptions
): RenderMarkdownResult {
  const { frontmatter, body } = splitFrontmatter(raw)
  const frontmatterHtml = renderFrontmatterHtml(frontmatter)
  const ctx: RenderContext = {
    checkboxIndex: 0,
    headingSlugs: new Map(),
    resolvedLookup: buildResolvedLookup(options?.existingPaths),
  }
  const bodyHtml = renderBlocks(body, ctx)
  return { frontmatterHtml, bodyHtml }
}

export function toggleCheckboxInSource(raw: string, checkboxIndex: number): string {
  if (!Number.isInteger(checkboxIndex) || checkboxIndex < 0) return raw

  const lineEnding = raw.includes('\r\n') ? '\r\n' : '\n'
  const lines = raw.split(/\r?\n/)
  const fmRange = findFrontmatterRange(raw)
  const startLine = fmRange ? fmRange.endLineIndex + 1 : 0

  let activeFence: { char: '`' | '~'; length: number } | null = null
  let currentIndex = 0

  for (let i = startLine; i < lines.length; i++) {
    const line = lines[i]
    // Strip leading blockquote prefixes to stay consistent with renderBlocks
    const stripped = line.replace(/^(?: {0,3}>[ \t]?)+/, '')

    if (activeFence) {
      if (isFenceClose(stripped, activeFence.char, activeFence.length)) {
        activeFence = null
      }
      continue
    }

    const opened = isFenceOpen(stripped)
    if (opened) {
      activeFence = { char: opened.char, length: opened.length }
      continue
    }

    const match = line.match(/^((?: {0,3}>[ \t]?)*[ \t]*[-*+][ \t]+\[)([ xX])(\](?:[ \t]+.*|[ \t]*))$/)
    if (match) {
      if (currentIndex === checkboxIndex) {
        const nextMark = match[2] === ' ' ? 'x' : ' '
        lines[i] = `${match[1]}${nextMark}${match[3]}`
        return lines.join(lineEnding)
      }
      currentIndex++
    }
  }

  return raw
}
