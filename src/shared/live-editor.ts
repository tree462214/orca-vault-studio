import { renderObsidianMarkdown, toggleCheckboxInSource } from './markdown.ts'
import {
  highlightLiveMarkdown,
  joinLiveBlocks,
  parseLiveBlocks,
  updateBlockRaw,
  type LiveBlock,
  type ParsedLiveDocument,
} from './live-blocks.ts'
import { toggleCheckboxOnLine, wrapSelectionMarkdown } from './veteran.ts'

export interface AutocompleteData {
  notes: Array<{ title: string; path: string; folder: string }>
  tags: string[]
}

export interface LiveEditorCallbacks {
  onChange: (nextContent: string) => void
  onWikilinkClick: (target: string, heading?: string) => void
  onTagClick: (tag: string) => void
  onSaveShortcut?: () => void
  getAutocompleteData?: () => AutocompleteData
}

export interface LiveEditorOptions {
  existingPaths: Set<string>
  readOnly?: boolean
  placeholder?: string
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function autoSizeTextarea(ta: HTMLTextAreaElement): void {
  ta.style.height = '0px'
  const next = Math.max(ta.scrollHeight, 26)
  ta.style.height = `${next}px`
}

function headingLevelClass(raw: string): string {
  const m = raw.match(/^ {0,3}(#{1,6})(?:[ \t]|$)/)
  if (!m) return ''
  return `obs-live-ta-h${m[1].length}`
}

function isMultiLineAtomicBlock(kind: LiveBlock['kind']): boolean {
  return kind === 'code' || kind === 'frontmatter' || kind === 'callout' || kind === 'table' || kind === 'blockquote'
}

function getListContinuation(beforeText: string): { clearEmpty: boolean; prefix: string } {
  const emptyTask = beforeText.match(/^([ \t]*[-*+][ \t]+\[[ xX]\][ \t]*)$/)
  if (emptyTask) return { clearEmpty: true, prefix: '' }
  const emptyBullet = beforeText.match(/^([ \t]*(?:[-*+]|\d+\.)[ \t]*)$/)
  if (emptyBullet) return { clearEmpty: true, prefix: '' }

  const task = beforeText.match(/^([ \t]*[-*+][ \t]+)\[[ xX]\][ \t]+/)
  if (task) return { clearEmpty: false, prefix: `${task[1]}[ ] ` }

  const bullet = beforeText.match(/^([ \t]*[-*+][ \t]+)/)
  if (bullet) return { clearEmpty: false, prefix: bullet[1] }

  const ordered = beforeText.match(/^([ \t]*)(\d+)\.([ \t]+)/)
  if (ordered) {
    const nextNum = Number.parseInt(ordered[2], 10) + 1
    return { clearEmpty: false, prefix: `${ordered[1]}${nextNum}.${ordered[3]}` }
  }

  return { clearEmpty: false, prefix: '' }
}

export class LivePreviewEditor {
  private container: HTMLElement
  private rootEl: HTMLDivElement
  private callbacks: LiveEditorCallbacks
  private existingPaths: Set<string>
  private readOnly: boolean
  private placeholder: string

  private rawContent = ''
  private parsed: ParsedLiveDocument = { lineEnding: '\n', blocks: [] }
  private activeBlockIndex: number | null = null
  private activeTextarea: HTMLTextAreaElement | null = null
  private suggestEl: HTMLDivElement | null = null
  private suggestItems: Array<{ label: string; sub?: string; insertText: string }> = []
  private suggestSelectedIdx = 0
  private suggestReplaceFrom = 0
  private suggestKind: 'wikilink' | 'tag' | null = null
  private isEmitting = false
  private destroyed = false

  constructor(
    container: HTMLElement,
    callbacks: LiveEditorCallbacks,
    options: LiveEditorOptions
  ) {
    this.container = container
    this.callbacks = callbacks
    this.existingPaths = options.existingPaths
    this.readOnly = Boolean(options.readOnly)
    this.placeholder =
      options.placeholder ??
      'Click here to start writing in Live Preview… Use # headings, [[wikilinks]], #tags, and > [!note] callouts.'

    this.rootEl = document.createElement('div')
    this.rootEl.className = 'obs-live-editor'
    this.container.innerHTML = ''
    this.container.appendChild(this.rootEl)
  }

  public setContent(
    raw: string,
    opts?: { preserveActiveBlock?: boolean; existingPaths?: Set<string>; readOnly?: boolean }
  ): void {
    if (this.destroyed) return
    if (opts?.existingPaths) this.existingPaths = opts.existingPaths
    if (opts?.readOnly !== undefined) this.readOnly = opts.readOnly

    // Avoid tearing down the textarea while this exact instance is emitting its own edit
    if (this.isEmitting && raw === this.rawContent) {
      return
    }

    const sameContent = raw === this.rawContent
    this.rawContent = raw
    this.parsed = parseLiveBlocks(raw)

    if (!opts?.preserveActiveBlock) {
      this.activeBlockIndex = null
    } else if (
      this.activeBlockIndex !== null &&
      !this.parsed.blocks.some((b) => b.index === this.activeBlockIndex && b.kind !== 'blank')
    ) {
      this.activeBlockIndex = null
    }

    if (sameContent && this.activeTextarea && document.activeElement === this.activeTextarea) {
      return
    }

    this.render()
  }

  public setExistingPaths(paths: Set<string>): void {
    this.existingPaths = paths
    if (!this.activeTextarea || document.activeElement !== this.activeTextarea) {
      this.render()
    }
  }

  public setReadOnly(readOnly: boolean): void {
    if (this.readOnly === readOnly) return
    this.readOnly = readOnly
    if (readOnly) {
      this.activeBlockIndex = null
    }
    this.render()
  }

  public focusBlock(blockIndex?: number, cursorPos: 'start' | 'end' = 'end'): void {
    if (this.destroyed || this.readOnly) return
    const editable = this.parsed.blocks.filter((b) => b.kind !== 'blank')
    if (editable.length === 0) {
      this.activateTrailingNewBlock()
      return
    }
    const target =
      blockIndex !== undefined
        ? editable.find((b) => b.index === blockIndex) ?? editable[editable.length - 1]
        : editable[0]
    this.activateBlock(target.index, cursorPos)
  }

  public destroy(): void {
    this.destroyed = true
    this.closeSuggest()
    this.activeTextarea = null
    this.activeBlockIndex = null
    this.rootEl.remove()
  }

  private closeSuggest(): void {
    if (this.suggestEl) {
      this.suggestEl.remove()
      this.suggestEl = null
    }
    this.suggestItems = []
    this.suggestKind = null
    this.suggestSelectedIdx = 0
  }

  private updateSuggest(ta: HTMLTextAreaElement, blockEl: HTMLElement): void {
    const provider = this.callbacks.getAutocompleteData
    if (!provider) return
    const caret = ta.selectionStart
    if (caret !== ta.selectionEnd) {
      this.closeSuggest()
      return
    }
    const before = ta.value.slice(0, caret)

    const wikiMatch = before.match(/\[\[([^\]\n]*)$/)
    const tagMatch = !wikiMatch ? before.match(/(?:^|\s)#([A-Za-z0-9_\-\uAC00-\uD7A3/]*)$/) : null

    if (!wikiMatch && !tagMatch) {
      this.closeSuggest()
      return
    }

    const data = provider()
    let items: Array<{ label: string; sub?: string; insertText: string }> = []
    if (wikiMatch) {
      const q = wikiMatch[1].trim().toLowerCase()
      this.suggestKind = 'wikilink'
      this.suggestReplaceFrom = caret - wikiMatch[0].length
      items = data.notes
        .filter(
          (n) =>
            !q ||
            n.title.toLowerCase().includes(q) ||
            n.path.toLowerCase().includes(q)
        )
        .slice(0, 8)
        .map((n) => ({
          label: n.title,
          sub: n.folder || undefined,
          insertText: `[[${n.path.replace(/\.md$/i, '')}]]`,
        }))
    } else if (tagMatch) {
      const q = tagMatch[1].toLowerCase()
      this.suggestKind = 'tag'
      this.suggestReplaceFrom = caret - tagMatch[1].length - 1
      items = data.tags
        .filter((t) => !q || t.toLowerCase().includes(q))
        .slice(0, 8)
        .map((t) => ({
          label: `#${t}`,
          insertText: `#${t} `,
        }))
    }

    if (items.length === 0) {
      this.closeSuggest()
      return
    }

    this.suggestItems = items
    this.suggestSelectedIdx = Math.min(this.suggestSelectedIdx, items.length - 1)
    this.renderSuggestPopover(ta, blockEl)
  }

  private renderSuggestPopover(ta: HTMLTextAreaElement, blockEl: HTMLElement): void {
    if (!this.suggestEl) {
      this.suggestEl = document.createElement('div')
      this.suggestEl.className = 'obs-suggest-popover'
      blockEl.appendChild(this.suggestEl)
    } else if (this.suggestEl.parentElement !== blockEl) {
      blockEl.appendChild(this.suggestEl)
    }

    this.suggestEl.innerHTML = ''
    this.suggestItems.forEach((item, idx) => {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = `obs-suggest-item${idx === this.suggestSelectedIdx ? ' is-selected' : ''}`
      row.innerHTML = `<span class="obs-suggest-label">${escapeHtml(item.label)}</span>${item.sub ? `<span class="obs-suggest-sub">${escapeHtml(item.sub)}</span>` : ''}`
      row.addEventListener('mousedown', (ev) => {
        ev.preventDefault()
        this.acceptSuggest(ta, idx)
      })
      this.suggestEl!.appendChild(row)
    })
  }

  private acceptSuggest(ta: HTMLTextAreaElement, idx: number): void {
    const item = this.suggestItems[idx]
    if (!item) return
    const caret = ta.selectionStart
    let after = ta.value.slice(caret)
    if (this.suggestKind === 'wikilink' && after.startsWith(']]')) {
      after = after.slice(2)
    }
    const before = ta.value.slice(0, this.suggestReplaceFrom)
    const nextVal = `${before}${item.insertText}${after}`
    const nextCursor = before.length + item.insertText.length
    ta.value = nextVal
    ta.setSelectionRange(nextCursor, nextCursor)
    this.closeSuggest()
    ta.dispatchEvent(new Event('input'))
    ta.focus()
  }

  private getEditableBlocks(): LiveBlock[] {
    return this.parsed.blocks.filter((b) => b.kind !== 'blank')
  }

  private activateBlock(
    blockIndex: number,
    cursorPos: 'start' | 'end' | number = 'end'
  ): void {
    if (this.readOnly || this.destroyed) return
    this.activeBlockIndex = blockIndex
    this.render()
    const ta = this.activeTextarea
    if (ta) {
      ta.focus()
      const pos =
        typeof cursorPos === 'number'
          ? Math.max(0, Math.min(cursorPos, ta.value.length))
          : cursorPos === 'start'
            ? 0
            : ta.value.length
      ta.setSelectionRange(pos, pos)
      autoSizeTextarea(ta)
    }
  }

  private activateTrailingNewBlock(): void {
    if (this.readOnly || this.destroyed) return
    const editable = this.getEditableBlocks()
    const last = editable[editable.length - 1]
    if (last && last.raw.trim() === '') {
      this.activateBlock(last.index, 'end')
      return
    }

    const le = this.parsed.lineEnding
    const nextContent =
      this.rawContent.length === 0
        ? ''
        : this.rawContent.endsWith(`${le}${le}`)
          ? this.rawContent
          : this.rawContent.endsWith(le)
            ? `${this.rawContent}${le}`
            : `${this.rawContent}${le}${le}`

    if (nextContent !== this.rawContent) {
      this.rawContent = nextContent
      this.parsed = parseLiveBlocks(nextContent)
    }

    // Create an explicit empty editing block at the end
    const syntheticIndex = this.parsed.blocks.length
    this.parsed = {
      lineEnding: this.parsed.lineEnding,
      blocks: [
        ...this.parsed.blocks,
        {
          index: syntheticIndex,
          kind: 'paragraph',
          raw: '',
          startLine: this.parsed.blocks.length,
          endLine: this.parsed.blocks.length,
          checkboxOffset: 0,
        },
      ],
    }
    this.activateBlock(syntheticIndex, 'start')
  }

  private commitCurrentBlockAndMove(delta: -1 | 1): void {
    if (this.activeBlockIndex === null) return
    const currentIdx = this.activeBlockIndex
    const fresh = parseLiveBlocks(this.rawContent)
    this.parsed = fresh
    const editable = fresh.blocks.filter((b) => b.kind !== 'blank')
    const pos = editable.findIndex((b) => b.index === currentIdx)
    const fallbackPos =
      pos >= 0
        ? pos
        : editable.findIndex((b) => b.index >= currentIdx)
    const nextPos = (fallbackPos >= 0 ? fallbackPos : editable.length) + delta

    if (nextPos >= 0 && nextPos < editable.length) {
      this.activateBlock(editable[nextPos].index, delta < 0 ? 'end' : 'start')
    } else if (delta > 0) {
      this.activateTrailingNewBlock()
    }
  }

  private emitChange(nextContent: string): void {
    this.rawContent = nextContent
    this.isEmitting = true
    try {
      this.callbacks.onChange(nextContent)
    } finally {
      this.isEmitting = false
    }
  }

  private render(): void {
    if (this.destroyed) return
    this.rootEl.innerHTML = ''
    this.activeTextarea = null

    const editableBlocks = this.getEditableBlocks()

    if (editableBlocks.length === 0 && this.activeBlockIndex === null) {
      const emptyHint = document.createElement('div')
      emptyHint.className = 'obs-live-empty'
      emptyHint.textContent = this.placeholder
      if (!this.readOnly) {
        emptyHint.addEventListener('click', () => this.activateTrailingNewBlock())
      }
      this.rootEl.appendChild(emptyHint)
      return
    }

    const frag = document.createDocumentFragment()

    for (const block of editableBlocks) {
      const blockEl = document.createElement('div')
      blockEl.className = `obs-live-block obs-live-kind-${block.kind}`
      blockEl.dataset.blockIndex = String(block.index)

      if (!this.readOnly && this.activeBlockIndex === block.index) {
        blockEl.classList.add('is-editing')

        const editWrap = document.createElement('div')
        editWrap.className = 'obs-live-edit-wrap'

        const mirror = document.createElement('div')
        mirror.className = 'obs-live-mirror'
        mirror.setAttribute('aria-hidden', 'true')

        const ta = document.createElement('textarea')
        ta.className = 'obs-live-textarea'
        ta.value = block.raw
        ta.spellcheck = false
        ta.rows = Math.max(1, block.raw.split(/\r?\n/).length)

        const syncStyleAndMirror = () => {
          const val = ta.value
          const hCls = headingLevelClass(val)
          const isMono =
            block.kind === 'code' || block.kind === 'frontmatter' || block.kind === 'table'

          for (const el of [ta, mirror]) {
            el.classList.remove(
              'obs-live-ta-h1',
              'obs-live-ta-h2',
              'obs-live-ta-h3',
              'obs-live-ta-h4',
              'obs-live-ta-h5',
              'obs-live-ta-h6',
              'obs-live-ta-mono'
            )
            if (hCls) el.classList.add(hCls)
            else if (isMono) el.classList.add('obs-live-ta-mono')
          }

          // Trailing newline ensures mirror height matches textarea when last line is empty
          const mirrorText = val.endsWith('\n') ? `${val} ` : val || ' '
          mirror.innerHTML = isMono
            ? escapeHtml(mirrorText)
            : highlightLiveMarkdown(mirrorText)
          autoSizeTextarea(ta)
        }

        syncStyleAndMirror()

        ta.addEventListener('input', () => {
          syncStyleAndMirror()
          const updated = updateBlockRaw(this.parsed, block.index, ta.value)
          block.raw = ta.value.replace(/\r?\n/g, this.parsed.lineEnding)
          this.emitChange(updated)
          this.updateSuggest(ta, blockEl)
        })

        ta.addEventListener('keydown', (ev) => {
          if (ev.isComposing) return

          // Handle active [[wikilink]] / #tag autocomplete popup first
          if (this.suggestEl && this.suggestItems.length > 0) {
            if (ev.key === 'ArrowDown') {
              ev.preventDefault()
              this.suggestSelectedIdx = (this.suggestSelectedIdx + 1) % this.suggestItems.length
              this.renderSuggestPopover(ta, blockEl)
              return
            }
            if (ev.key === 'ArrowUp') {
              ev.preventDefault()
              this.suggestSelectedIdx =
                (this.suggestSelectedIdx - 1 + this.suggestItems.length) % this.suggestItems.length
              this.renderSuggestPopover(ta, blockEl)
              return
            }
            if (ev.key === 'Enter' || ev.key === 'Tab') {
              ev.preventDefault()
              this.acceptSuggest(ta, this.suggestSelectedIdx)
              return
            }
            if (ev.key === 'Escape') {
              ev.preventDefault()
              this.closeSuggest()
              return
            }
          }

          if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 's') {
            ev.preventDefault()
            this.callbacks.onSaveShortcut?.()
            return
          }
          // Obsidian Veteran Formatting Hotkeys: Cmd+B / I / E / Shift+H / Shift+X / L
          if ((ev.metaKey || ev.ctrlKey) && !ev.altKey) {
            const k = ev.key.toLowerCase()
            const applyWrap = (pre: string, suf: string) => {
              ev.preventDefault()
              const res = wrapSelectionMarkdown(
                ta.value,
                ta.selectionStart,
                ta.selectionEnd,
                pre,
                suf
              )
              ta.value = res.value
              ta.setSelectionRange(res.selectionStart, res.selectionEnd)
              ta.dispatchEvent(new Event('input'))
            }
            if (k === 'b' && !ev.shiftKey) {
              applyWrap('**', '**')
              return
            }
            if (k === 'i' && !ev.shiftKey) {
              applyWrap('*', '*')
              return
            }
            if (k === 'e' && !ev.shiftKey) {
              applyWrap('`', '`')
              return
            }
            if (k === 'h' && ev.shiftKey) {
              applyWrap('==', '==')
              return
            }
            if (k === 'x' && ev.shiftKey) {
              applyWrap('~~', '~~')
              return
            }
            if (k === 'l' && !ev.shiftKey && !isMultiLineAtomicBlock(block.kind)) {
              ev.preventDefault()
              const nextLine = toggleCheckboxOnLine(ta.value)
              const delta = nextLine.length - ta.value.length
              const nextPos = Math.max(0, ta.selectionStart + delta)
              ta.value = nextLine
              ta.setSelectionRange(nextPos, nextPos)
              ta.dispatchEvent(new Event('input'))
              return
            }
          }
          if (ev.key === 'Escape') {
            ev.preventDefault()
            ta.blur()
            return
          }
          if (ev.key === 'Tab') {
            ev.preventDefault()
            const start = ta.selectionStart
            const end = ta.selectionEnd
            const nextVal = `${ta.value.slice(0, start)}  ${ta.value.slice(end)}`
            ta.value = nextVal
            ta.setSelectionRange(start + 2, start + 2)
            ta.dispatchEvent(new Event('input'))
            return
          }
          // Obsidian-style Enter: immediately commit & render the finished line, open next line!
          if (
            ev.key === 'Enter' &&
            !ev.shiftKey &&
            !ev.altKey &&
            !ev.metaKey &&
            !ev.ctrlKey &&
            !isMultiLineAtomicBlock(block.kind)
          ) {
            ev.preventDefault()
            const start = ta.selectionStart
            const end = ta.selectionEnd
            const before = ta.value.slice(0, start)
            const after = ta.value.slice(end)
            const cont = getListContinuation(before)

            if (cont.clearEmpty && after.length === 0) {
              ta.value = ''
              ta.dispatchEvent(new Event('input'))
              return
            }

            const le = this.parsed.lineEnding
            const nextLineText = `${cont.prefix}${after}`
            const replacement = `${before}${le}${nextLineText}`
            const updatedContent = updateBlockRaw(this.parsed, block.index, replacement)
            const targetStartLine = block.startLine + 1

            this.parsed = parseLiveBlocks(updatedContent)
            this.emitChange(updatedContent)

            // Find the newly created line block (or create an editable slot if empty)
            let nextBlock = this.parsed.blocks.find(
              (b) => b.startLine <= targetStartLine && b.endLine >= targetStartLine
            )
            if (!nextBlock || nextBlock.kind === 'blank') {
              // Keep the newly created empty line directly editable
              const insertAt = nextBlock ? nextBlock.index : this.parsed.blocks.length
              const blocksCopy = [...this.parsed.blocks]
              if (nextBlock && nextBlock.raw === '') {
                blocksCopy[insertAt] = { ...nextBlock, kind: 'paragraph' }
                this.parsed = { lineEnding: le, blocks: blocksCopy }
                this.activateBlock(insertAt, cont.prefix.length)
              } else {
                this.activateTrailingNewBlock()
              }
            } else {
              this.activateBlock(nextBlock.index, cont.prefix.length)
            }
            return
          }
          // Backspace at column 0 merges with previous line seamlessly
          if (
            ev.key === 'Backspace' &&
            ta.selectionStart === 0 &&
            ta.selectionEnd === 0 &&
            !isMultiLineAtomicBlock(block.kind)
          ) {
            const idxInBlocks = this.parsed.blocks.findIndex((b) => b.index === block.index)
            if (idxInBlocks > 0) {
              const prev = this.parsed.blocks[idxInBlocks - 1]
              if (!isMultiLineAtomicBlock(prev.kind)) {
                ev.preventDefault()
                const joinOffset = prev.kind === 'blank' ? 0 : prev.raw.length
                const mergedRaw = prev.kind === 'blank' ? ta.value : `${prev.raw}${ta.value}`
                const remaining = this.parsed.blocks
                  .filter((_, i) => i !== idxInBlocks)
                  .map((b, i) => (i === idxInBlocks - 1 ? { ...b, raw: mergedRaw } : b))
                const updatedContent = joinLiveBlocks(remaining, this.parsed.lineEnding)
                const prevStartLine = prev.startLine
                this.parsed = parseLiveBlocks(updatedContent)
                this.emitChange(updatedContent)
                const target = this.parsed.blocks.find(
                  (b) => b.startLine <= prevStartLine && b.endLine >= prevStartLine
                )
                if (target && target.kind !== 'blank') {
                  this.activateBlock(target.index, joinOffset)
                } else {
                  this.activeBlockIndex = null
                  this.render()
                }
                return
              }
            }
          }
          if (ev.key === 'ArrowUp' && !ev.shiftKey && !ev.altKey && !ev.metaKey && !ev.ctrlKey) {
            const before = ta.value.slice(0, ta.selectionStart)
            if (!before.includes('\n')) {
              ev.preventDefault()
              this.commitCurrentBlockAndMove(-1)
            }
            return
          }
          if (ev.key === 'ArrowDown' && !ev.shiftKey && !ev.altKey && !ev.metaKey && !ev.ctrlKey) {
            const after = ta.value.slice(ta.selectionEnd)
            if (!after.includes('\n')) {
              ev.preventDefault()
              this.commitCurrentBlockAndMove(1)
            }
            return
          }
        })

        ta.addEventListener('blur', () => {
          if (this.destroyed) return
          this.closeSuggest()
          if (this.activeTextarea === ta) {
            this.activeBlockIndex = null
            this.activeTextarea = null
            this.parsed = parseLiveBlocks(this.rawContent)
            this.render()
          }
        })

        editWrap.append(mirror, ta)
        blockEl.appendChild(editWrap)
        this.activeTextarea = ta
        window.requestAnimationFrame(() => {
          if (!this.destroyed && this.activeTextarea === ta) {
            autoSizeTextarea(ta)
          }
        })
      } else {
        const rendered = renderObsidianMarkdown(block.raw, {
          existingPaths: this.existingPaths,
        })
        const viewEl = document.createElement('div')
        viewEl.className = block.kind === 'frontmatter' ? 'obs-live-fm' : 'obs-markdown obs-live-preview-block'
        viewEl.innerHTML =
          block.kind === 'frontmatter'
            ? rendered.frontmatterHtml || `<pre class="os-codeblock"><code>${escapeHtml(block.raw)}</code></pre>`
            : rendered.bodyHtml

        viewEl.addEventListener('click', (ev) => {
          const target = ev.target as HTMLElement | null
          if (!target) return

          // 1. Direct checkbox toggle without entering raw edit mode
          if (target instanceof HTMLInputElement && target.type === 'checkbox') {
            ev.stopPropagation()
            if (this.readOnly) {
              ev.preventDefault()
              return
            }
            const localIdx = Number.parseInt(target.dataset.checkboxIndex ?? '-1', 10)
            if (!Number.isNaN(localIdx) && localIdx >= 0) {
              const globalIdx = block.checkboxOffset + localIdx
              const toggled = toggleCheckboxInSource(this.rawContent, globalIdx)
              this.parsed = parseLiveBlocks(toggled)
              this.emitChange(toggled)
              this.render()
            }
            return
          }

          // 2. Wikilink navigation on Cmd/Ctrl+click (or plain click in readOnly)
          const wiki = target.closest<HTMLElement>('.os-wikilink')
          if (wiki && (ev.metaKey || ev.ctrlKey || this.readOnly)) {
            ev.preventDefault()
            ev.stopPropagation()
            const linkTarget = wiki.dataset.wikilink
            if (linkTarget) {
              this.callbacks.onWikilinkClick(linkTarget, wiki.dataset.heading || undefined)
            }
            return
          }

          // 3. Tag click on Cmd/Ctrl+click (or plain click in readOnly)
          const tagEl = target.closest<HTMLElement>('.os-tag')
          if (tagEl && (ev.metaKey || ev.ctrlKey || this.readOnly)) {
            ev.preventDefault()
            ev.stopPropagation()
            const tag = tagEl.dataset.tag
            if (tag) this.callbacks.onTagClick(tag)
            return
          }

          // 4. External links on Cmd/Ctrl+click
          const anchor = target.closest<HTMLAnchorElement>('a[href]')
          if (anchor && (ev.metaKey || ev.ctrlKey || this.readOnly)) {
            return
          }

          // 5. Enter live inline edit on this block
          if (!this.readOnly) {
            ev.preventDefault()
            this.activateBlock(block.index, 'end')
          }
        })

        blockEl.appendChild(viewEl)
      }

      frag.appendChild(blockEl)
    }

    // Trailing clickable area so clicking below the last block lets the user keep typing
    if (!this.readOnly) {
      const tailHit = document.createElement('div')
      tailHit.className = 'obs-live-tail-hit'
      tailHit.title = 'Click to add a new paragraph'
      tailHit.addEventListener('click', () => this.activateTrailingNewBlock())
      frag.appendChild(tailHit)
    }

    this.rootEl.appendChild(frag)
  }
}
