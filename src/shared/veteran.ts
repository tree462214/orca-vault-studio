export function wrapSelectionMarkdown(
  value: string,
  start: number,
  end: number,
  prefix: string,
  suffix: string
): { value: string; selectionStart: number; selectionEnd: number } {
  const before = value.slice(0, start)
  const selected = value.slice(start, end)
  const after = value.slice(end)

  // Unwrap if already surrounded by prefix/suffix
  if (before.endsWith(prefix) && after.startsWith(suffix)) {
    const nextValue =
      before.slice(0, before.length - prefix.length) +
      selected +
      after.slice(suffix.length)
    return {
      value: nextValue,
      selectionStart: start - prefix.length,
      selectionEnd: end - prefix.length,
    }
  }

  const nextValue = `${before}${prefix}${selected}${suffix}${after}`
  return {
    value: nextValue,
    selectionStart: start + prefix.length,
    selectionEnd: end + prefix.length,
  }
}

export function toggleCheckboxOnLine(line: string): string {
  const taskMatch = line.match(/^([ \t]*[-*+][ \t]+\[)([ xX])(\].*)$/)
  if (taskMatch) {
    const next = taskMatch[2] === ' ' ? 'x' : ' '
    return `${taskMatch[1]}${next}${taskMatch[3]}`
  }
  const bulletMatch = line.match(/^([ \t]*[-*+][ \t]+)(.*)$/)
  if (bulletMatch) {
    return `${bulletMatch[1]}[ ] ${bulletMatch[2]}`
  }
  const indentMatch = line.match(/^([ \t]*)(.*)$/)
  const indent = indentMatch ? indentMatch[1] : ''
  const body = indentMatch ? indentMatch[2] : line
  return `${indent}- [ ] ${body}`
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function countTextMatches(content: string, query: string): number {
  if (!query) return 0
  const re = new RegExp(escapeRegExp(query), 'gi')
  const matches = content.match(re)
  return matches ? matches.length : 0
}

export function replaceTextMatches(
  content: string,
  query: string,
  replacement: string,
  replaceAll: boolean
): { content: string; replaced: number } {
  if (!query) return { content, replaced: 0 }
  const re = new RegExp(escapeRegExp(query), replaceAll ? 'gi' : 'i')
  let count = 0
  const next = content.replace(re, () => {
    count++
    return replacement
  })
  return { content: next, replaced: count }
}

export function linkUnlinkedMention(
  raw: string,
  term: string,
  targetNoExt: string
): { content: string; changed: boolean } {
  const cleanTerm = term.trim()
  if (!cleanTerm) return { content: raw, changed: false }

  const lineEnding = raw.includes('\r\n') ? '\r\n' : '\n'
  const lines = raw.split(/\r?\n/)
  let startIdx = 0
  if (lines[0] === '---') {
    for (let j = 1; j < lines.length; j++) {
      if (lines[j] === '---' || lines[j] === '...') {
        startIdx = j + 1
        break
      }
    }
  }

  let inFence: { char: string; count: number } | null = null
  let changed = false
  const escaped = escapeRegExp(cleanTerm)
  const termRe = new RegExp(escaped, 'i')

  const linkText =
    targetNoExt.toLowerCase() === cleanTerm.toLowerCase()
      ? `[[${targetNoExt}]]`
      : `[[${targetNoExt}|${cleanTerm}]]`

  for (let i = startIdx; i < lines.length && !changed; i++) {
    const line = lines[i]
    const trimmed = line.trimStart()
    if (inFence) {
      if (new RegExp(`^${inFence.char}{${inFence.count},}\\s*$`).test(trimmed)) inFence = null
      continue
    }
    const open = trimmed.match(/^(`{3,}|~{3,})/)
    if (open) {
      inFence = { char: open[1][0], count: open[1].length }
      continue
    }

    // Split line by existing [[...]] and `...` spans so we only touch plain text
    const segments = line.split(/(\[\[[^\]\n]+\]\]|`[^`\n]+`)/g)
    for (let s = 0; s < segments.length; s++) {
      if (s % 2 === 1) continue // inside wikilink or inline code
      const m = segments[s].match(termRe)
      if (m && m.index !== undefined) {
        segments[s] =
          segments[s].slice(0, m.index) +
          linkText +
          segments[s].slice(m.index + m[0].length)
        lines[i] = segments.join('')
        changed = true
        break
      }
    }
  }

  return { content: changed ? lines.join(lineEnding) : raw, changed }
}

export function formatDailyNotePath(date: Date, folder = ''): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  const cleanFolder = folder.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  const filename = `${y}-${m}-${d}.md`
  return cleanFolder ? `${cleanFolder}/${filename}` : filename
}
