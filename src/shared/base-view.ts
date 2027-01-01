import type { NoteSummary, VaultSnapshot, VaultTreeNode } from '../protocol.ts'
import {
  ALL_BASE_COLUMNS,
  parseBaseYaml,
  queryBaseNotes,
  serializeBaseYaml,
  type BaseColumnKey,
  type BaseConfig,
} from './base.ts'

export interface BaseViewCallbacks {
  onConfigChange: (nextYaml: string) => void
  onOpenNote: (notePath: string) => void
  onCreateNoteInFolder: (folder: string) => void
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function collectFolders(nodes: VaultTreeNode[]): string[] {
  const out: string[] = []
  for (const n of nodes) {
    if (n.kind === 'folder') {
      out.push(n.path)
      if (n.children?.length) out.push(...collectFolders(n.children))
    }
  }
  return out
}

function formatDate(ms: number): string {
  if (!ms) return '—'
  try {
    const d = new Date(ms)
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    const hh = String(d.getHours()).padStart(2, '0')
    const mm = String(d.getMinutes()).padStart(2, '0')
    return `${y}-${m}-${day} ${hh}:${mm}`
  } catch {
    return '—'
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

export function mountBaseView(
  container: HTMLElement,
  baseTitle: string,
  initialYaml: string,
  snapshot: VaultSnapshot | null,
  callbacks: BaseViewCallbacks
): void {
  const config: BaseConfig = parseBaseYaml(initialYaml)

  const root = document.createElement('div')
  root.className = 'obs-base-view'

  const render = () => {
    root.innerHTML = ''
    const notes = snapshot?.notes ?? []
    const rows = queryBaseNotes(notes, config)
    const folders = collectFolders(snapshot?.tree ?? [])
    const tags = (snapshot?.tags ?? []).map((t) => t.tag)

    // --- Toolbar ---
    const toolbar = document.createElement('div')
    toolbar.className = 'obs-base-toolbar'

    const titleWrap = document.createElement('div')
    titleWrap.className = 'obs-base-title-wrap'
    titleWrap.innerHTML = `<span class="obs-base-title">${escapeHtml(baseTitle)}</span><span class="obs-base-count">${rows.length} ${rows.length === 1 ? 'note' : 'notes'}</span>`

    const controls = document.createElement('div')
    controls.className = 'obs-base-controls'

    // Folder filter
    const folderSelect = document.createElement('select')
    folderSelect.className = 'obs-base-select'
    folderSelect.title = 'Filter by folder'
    const allOpt = document.createElement('option')
    allOpt.value = ''
    allOpt.textContent = 'All Folders'
    folderSelect.appendChild(allOpt)
    for (const f of folders) {
      const opt = document.createElement('option')
      opt.value = f
      opt.textContent = f
      if (config.filters.folder === f) opt.selected = true
      folderSelect.appendChild(opt)
    }
    folderSelect.addEventListener('change', () => {
      config.filters.folder = folderSelect.value
      callbacks.onConfigChange(serializeBaseYaml(config))
      render()
    })

    // Tag filter
    const tagSelect = document.createElement('select')
    tagSelect.className = 'obs-base-select'
    tagSelect.title = 'Filter by tag'
    const allTagOpt = document.createElement('option')
    allTagOpt.value = ''
    allTagOpt.textContent = 'All Tags'
    tagSelect.appendChild(allTagOpt)
    for (const t of tags) {
      const opt = document.createElement('option')
      opt.value = t
      opt.textContent = `#${t}`
      if (config.filters.tag === t) opt.selected = true
      tagSelect.appendChild(opt)
    }
    tagSelect.addEventListener('change', () => {
      config.filters.tag = tagSelect.value
      callbacks.onConfigChange(serializeBaseYaml(config))
      render()
    })

    // Search input
    const queryInput = document.createElement('input')
    queryInput.type = 'text'
    queryInput.className = 'obs-base-input'
    queryInput.placeholder = 'Filter notes…'
    queryInput.value = config.filters.query
    queryInput.addEventListener('input', () => {
      config.filters.query = queryInput.value
      callbacks.onConfigChange(serializeBaseYaml(config))
      renderTableOnly()
    })

    const newNoteBtn = document.createElement('button')
    newNoteBtn.type = 'button'
    newNoteBtn.className = 'obs-btn obs-btn-accent'
    newNoteBtn.textContent = '+ New Note'
    newNoteBtn.addEventListener('click', () => {
      callbacks.onCreateNoteInFolder(config.filters.folder)
    })

    controls.append(folderSelect, tagSelect, queryInput, newNoteBtn)
    toolbar.append(titleWrap, controls)

    const tableWrap = document.createElement('div')
    tableWrap.className = 'obs-base-table-wrap'

    const renderTableOnly = () => {
      const currentRows = queryBaseNotes(notes, config)
      const countEl = titleWrap.querySelector('.obs-base-count')
      if (countEl) {
        countEl.textContent = `${currentRows.length} ${currentRows.length === 1 ? 'note' : 'notes'}`
      }
      tableWrap.innerHTML = ''

      if (currentRows.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'obs-base-empty'
        empty.textContent = 'No matching notes in this Base.'
        tableWrap.appendChild(empty)
        return
      }

      const table = document.createElement('table')
      table.className = 'obs-base-table'

      const thead = document.createElement('thead')
      const headRow = document.createElement('tr')
      for (const colKey of config.view.columns) {
        const colDef = ALL_BASE_COLUMNS.find((c) => c.key === colKey)
        const th = document.createElement('th')
        th.className = 'obs-base-th'
        const isSorted = config.view.sortProperty === colKey
        const arrow = isSorted ? (config.view.sortDirection === 'ASC' ? ' ↑' : ' ↓') : ''
        th.textContent = `${colDef?.label ?? colKey}${arrow}`
        th.addEventListener('click', () => {
          if (config.view.sortProperty === colKey) {
            config.view.sortDirection = config.view.sortDirection === 'ASC' ? 'DESC' : 'ASC'
          } else {
            config.view.sortProperty = colKey
            config.view.sortDirection = colKey === 'file.mtime' ? 'DESC' : 'ASC'
          }
          callbacks.onConfigChange(serializeBaseYaml(config))
          renderTableOnly()
        })
        headRow.appendChild(th)
      }
      thead.appendChild(headRow)
      table.appendChild(thead)

      const tbody = document.createElement('tbody')
      for (const note of currentRows) {
        const tr = document.createElement('tr')
        tr.className = 'obs-base-tr'
        for (const colKey of config.view.columns) {
          const td = document.createElement('td')
          td.className = 'obs-base-td'
          fillCell(td, colKey, note)
          tr.appendChild(td)
        }
        tr.addEventListener('click', () => {
          callbacks.onOpenNote(note.path)
        })
        tbody.appendChild(tr)
      }
      table.appendChild(tbody)
      tableWrap.appendChild(table)
    }

    const fillCell = (td: HTMLTableCellElement, colKey: BaseColumnKey, note: NoteSummary) => {
      switch (colKey) {
        case 'file.name':
          td.innerHTML = `<span class="obs-base-note-link">${escapeHtml(note.title)}</span>`
          break
        case 'file.folder':
          td.innerHTML = note.folder
            ? `<span class="obs-base-muted">${escapeHtml(note.folder)}</span>`
            : '<span class="obs-base-muted">/</span>'
          break
        case 'file.tags':
          if (!note.tags.length) {
            td.innerHTML = '<span class="obs-base-muted">—</span>'
          } else {
            for (const tag of note.tags.slice(0, 4)) {
              const pill = document.createElement('span')
              pill.className = 'os-tag obs-base-tag'
              pill.textContent = `#${tag}`
              pill.addEventListener('click', (ev) => {
                ev.stopPropagation()
                config.filters.tag = config.filters.tag === tag ? '' : tag
                callbacks.onConfigChange(serializeBaseYaml(config))
                render()
              })
              td.appendChild(pill)
            }
          }
          break
        case 'file.links':
          td.textContent = String(note.outgoingLinks.length)
          break
        case 'file.backlinks':
          td.textContent = String(note.backlinks.length)
          break
        case 'file.mtime':
          td.innerHTML = `<span class="obs-base-muted">${formatDate(note.updatedAt)}</span>`
          break
        case 'file.size':
          td.innerHTML = `<span class="obs-base-muted">${formatSize(note.size)}</span>`
          break
      }
    }

    renderTableOnly()
    root.append(toolbar, tableWrap)
  }

  container.innerHTML = ''
  container.appendChild(root)
  render()
}
