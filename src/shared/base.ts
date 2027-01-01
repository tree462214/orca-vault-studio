import type { NoteSummary } from '../protocol.ts'

export type BaseColumnKey =
  | 'file.name'
  | 'file.folder'
  | 'file.tags'
  | 'file.links'
  | 'file.backlinks'
  | 'file.mtime'
  | 'file.size'

export type BaseSortDirection = 'ASC' | 'DESC'

export interface BaseConfig {
  filters: {
    folder: string
    tag: string
    query: string
  }
  view: {
    type: 'table'
    name: string
    columns: BaseColumnKey[]
    sortProperty: BaseColumnKey
    sortDirection: BaseSortDirection
  }
}

export const ALL_BASE_COLUMNS: Array<{ key: BaseColumnKey; label: string }> = [
  { key: 'file.name', label: 'Note' },
  { key: 'file.folder', label: 'Folder' },
  { key: 'file.tags', label: 'Tags' },
  { key: 'file.links', label: 'Links' },
  { key: 'file.backlinks', label: 'Backlinks' },
  { key: 'file.mtime', label: 'Modified' },
  { key: 'file.size', label: 'Size' },
]

const VALID_COLUMNS = new Set<string>(ALL_BASE_COLUMNS.map((c) => c.key))

export function defaultBaseConfig(name = 'Table'): BaseConfig {
  return {
    filters: {
      folder: '',
      tag: '',
      query: '',
    },
    view: {
      type: 'table',
      name,
      columns: ['file.name', 'file.folder', 'file.tags', 'file.links', 'file.mtime'],
      sortProperty: 'file.mtime',
      sortDirection: 'DESC',
    },
  }
}

function unquoteYaml(val: string): string {
  const trimmed = val.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  }
  return trimmed
}

function quoteYaml(val: string): string {
  return `"${val.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

export function parseBaseYaml(raw: string): BaseConfig {
  const cfg = defaultBaseConfig()
  if (!raw || !raw.trim()) return cfg

  const lines = raw.split(/\r?\n/)
  let section: '' | 'filters' | 'views' = ''
  let subSection: '' | 'order' | 'sort' = ''
  const parsedColumns: BaseColumnKey[] = []

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    if (/^filters:\s*$/.test(rawLine)) {
      section = 'filters'
      subSection = ''
      continue
    }
    if (/^views:\s*$/.test(rawLine)) {
      section = 'views'
      subSection = ''
      continue
    }

    if (section === 'filters') {
      const mFolder = trimmed.match(/^folder:\s*(.*)$/)
      if (mFolder) {
        cfg.filters.folder = unquoteYaml(mFolder[1])
        continue
      }
      const mTag = trimmed.match(/^tag:\s*(.*)$/)
      if (mTag) {
        cfg.filters.tag = unquoteYaml(mTag[1]).replace(/^#/, '')
        continue
      }
      const mQuery = trimmed.match(/^query:\s*(.*)$/)
      if (mQuery) {
        cfg.filters.query = unquoteYaml(mQuery[1])
        continue
      }
      // Also recognize Obsidian expression syntax: file.inFolder("...") / file.hasTag("...")
      const exprFolder = trimmed.match(/file\.inFolder\(\s*["']([^"']+)["']\s*\)/)
      if (exprFolder) cfg.filters.folder = exprFolder[1]
      const exprTag = trimmed.match(/file\.hasTag\(\s*["']#?([^"']+)["']\s*\)/)
      if (exprTag) cfg.filters.tag = exprTag[1]
      continue
    }

    if (section === 'views') {
      if (/^order:\s*$/.test(trimmed)) {
        subSection = 'order'
        continue
      }
      if (/^sort:\s*$/.test(trimmed)) {
        subSection = 'sort'
        continue
      }
      const mName = trimmed.match(/^(?:-\s*)?name:\s*(.*)$/)
      if (mName) {
        cfg.view.name = unquoteYaml(mName[1]) || 'Table'
        continue
      }
      if (subSection === 'order') {
        const mItem = trimmed.match(/^-\s*(.+)$/)
        if (mItem) {
          const col = unquoteYaml(mItem[1])
          if (VALID_COLUMNS.has(col)) {
            parsedColumns.push(col as BaseColumnKey)
          }
          continue
        }
      }
      if (subSection === 'sort') {
        const mProp = trimmed.match(/^(?:-\s*)?property:\s*(.*)$/)
        if (mProp) {
          const col = unquoteYaml(mProp[1])
          if (VALID_COLUMNS.has(col)) {
            cfg.view.sortProperty = col as BaseColumnKey
          }
          continue
        }
        const mDir = trimmed.match(/^direction:\s*(ASC|DESC)$/i)
        if (mDir) {
          cfg.view.sortDirection = mDir[1].toUpperCase() as BaseSortDirection
          continue
        }
      }
    }
  }

  if (parsedColumns.length > 0) {
    cfg.view.columns = parsedColumns
  }

  return cfg
}

export function serializeBaseYaml(cfg: BaseConfig): string {
  const lines: string[] = [
    'filters:',
    `  folder: ${quoteYaml(cfg.filters.folder)}`,
    `  tag: ${quoteYaml(cfg.filters.tag)}`,
    `  query: ${quoteYaml(cfg.filters.query)}`,
    'views:',
    '  - type: table',
    `    name: ${quoteYaml(cfg.view.name || 'Table')}`,
    '    order:',
    ...cfg.view.columns.map((c) => `      - ${c}`),
    '    sort:',
    `      - property: ${cfg.view.sortProperty}`,
    `        direction: ${cfg.view.sortDirection}`,
    '',
  ]
  return lines.join('\n')
}

export function queryBaseNotes(notes: NoteSummary[], cfg: BaseConfig): NoteSummary[] {
  const folderFilter = cfg.filters.folder.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase()
  const tagFilter = cfg.filters.tag.trim().replace(/^#/, '').toLowerCase()
  const queryFilter = cfg.filters.query.trim().toLowerCase()

  const filtered = notes.filter((n) => {
    if (folderFilter) {
      const f = n.folder.toLowerCase()
      if (f !== folderFilter && !f.startsWith(`${folderFilter}/`)) {
        return false
      }
    }
    if (tagFilter) {
      const has = n.tags.some((t) => {
        const clean = t.replace(/^#/, '').toLowerCase()
        return clean === tagFilter || clean.startsWith(`${tagFilter}/`)
      })
      if (!has) return false
    }
    if (queryFilter) {
      const hay = `${n.title} ${n.path} ${n.tags.join(' ')}`.toLowerCase()
      if (!hay.includes(queryFilter)) return false
    }
    return true
  })

  const dir = cfg.view.sortDirection === 'ASC' ? 1 : -1
  const prop = cfg.view.sortProperty

  return [...filtered].sort((a, b) => {
    let cmp = 0
    switch (prop) {
      case 'file.name':
        cmp = a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' })
        break
      case 'file.folder':
        cmp = a.folder.localeCompare(b.folder, undefined, { numeric: true, sensitivity: 'base' })
        break
      case 'file.tags':
        cmp = a.tags.join(',').localeCompare(b.tags.join(','), undefined, { sensitivity: 'base' })
        break
      case 'file.links':
        cmp = a.outgoingLinks.length - b.outgoingLinks.length
        break
      case 'file.backlinks':
        cmp = a.backlinks.length - b.backlinks.length
        break
      case 'file.size':
        cmp = a.size - b.size
        break
      case 'file.mtime':
      default:
        cmp = a.updatedAt - b.updatedAt
        break
    }
    if (cmp !== 0) return cmp * dir
    return a.path.localeCompare(b.path)
  })
}
