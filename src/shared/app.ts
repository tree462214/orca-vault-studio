import type { Disposable, EditorDocument, EditorSession } from 'orca/frame'
import type {
  GraphNode,
  NoteDocument,
  NoteSummary,
  SearchHit,
  VaultChangedEvent,
  VaultSnapshot,
  VaultTreeNode
} from '../protocol.ts'
import { defaultBaseConfig, serializeBaseYaml } from './base.ts'
import { ObsidianGraph } from './graph.ts'
import {
  applyViewportWidth,
  closeTab,
  createInitialLayout,
  createResponsiveSidebarState,
  findLeaf,
  listLeaves,
  moveOrSplitTab,
  nextUntitledBasePath,
  nextUntitledNotePath,
  openGraphOnRight,
  openTabInLeaf,
  replaceTabInLeaf,
  setActiveTab,
  setSidebarCollapsed,
  setSplitRatio,
  setTabViewMode,
  type DropZone,
  type PaneViewMode,
  type ResponsiveSidebarState,
  type TabItem,
  type WorkspaceLayout
} from './layout.ts'
import { LivePreviewEditor } from './live-editor.ts'
import { renderObsidianMarkdown, toggleCheckboxInSource } from './markdown.ts'
import {
  PaneWorkspace,
  setExternalDragPayload,
  type DragPayload
} from './pane-workspace.ts'
import {
  countTextMatches,
  formatDailyNotePath,
  linkUnlinkedMention,
  replaceTextMatches
} from './veteran.ts'

export interface MountOptions {
  mode: 'panel' | 'editor'
}

type PanelView = 'notes' | 'edit' | 'preview' | 'graph'
type EditorView = 'edit' | 'split' | 'preview' | 'graph'
type SaveStatus = 'idle' | 'saved' | 'unsaved' | 'saving' | 'synced' | 'error' | 'readonly'

type InlineBanner =
  | { kind: 'new-note'; initialPath: string }
  | { kind: 'rename-note'; path: string }
  | { kind: 'delete-note'; path: string }
  | { kind: 'find-replace'; query?: string }
  | { kind: 'new-folder'; parentFolder: string }
  | { kind: 'rename-folder'; path: string }
  | { kind: 'delete-folder'; path: string }
  | { kind: 'create-link'; targetPath: string; displayLabel: string }
  | { kind: 'external-conflict'; path: string }
  | { kind: 'deleted-externally'; path: string }
  | null

type RightSidebarTab = 'backlinks' | 'outline' | 'local-graph'

interface StudioState {
  mode: 'panel' | 'editor'
  snapshot: VaultSnapshot | null
  loading: boolean
  error: string | null
  panelView: PanelView
  editorView: EditorView
  lastEditorNoteView: 'edit' | 'split' | 'preview'
  lastPanelNoteView: 'edit' | 'preview'
  sidebarCollapsed: boolean
  rightSidebarCollapsed: boolean
  rightSidebarTab: RightSidebarTab
  collapsedFolders: Set<string>
  selectedFolder: string | null
  searchQuery: string
  activeTag: string | null
  searchHits: SearchHit[] | null
  activeSource: 'vault' | 'document'
  activeNotePath: string | null
  activeNoteDoc: NoteDocument | null
  content: string
  dirty: boolean
  saveStatus: SaveStatus
  statusDetail: string
  backlinksOpen: boolean
  banner: InlineBanner
  hoveredGraphNode: GraphNode | null
  hasWorkspaceDoc: boolean
  docReadOnly: boolean
  docContent: string
}

const ACTIVE_NOTE_STORAGE_KEY = 'activeNotePath'
const BOOKMARKS_STORAGE_KEY = 'bookmarkedNotes'
const AUTO_SAVE_DELAY_MS = 600
const PREVIEW_DEBOUNCE_MS = 70
const SEARCH_DEBOUNCE_MS = 160
const SNAPSHOT_REFRESH_DEBOUNCE_MS = 140
const OWN_WRITE_SUPPRESS_MS = 2500

const ICONS = {
  gem: '<svg class="obs-icon" viewBox="0 0 24 24"><polygon points="12 2 19 8 16 21 8 21 5 8 12 2"></polygon><polyline points="12 2 15 10 12 21"></polyline></svg>',
  search: '<svg class="obs-icon" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"></circle><line x1="20" y1="20" x2="16.2" y2="16.2"></line></svg>',
  plus: '<svg class="obs-icon" viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>',
  folder: '<svg class="obs-icon" viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>',
  folderPlus: '<svg class="obs-icon" viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path><line x1="12" y1="11" x2="12" y2="16"></line><line x1="9.5" y1="13.5" x2="14.5" y2="13.5"></line></svg>',
  more: '<svg class="obs-icon" viewBox="0 0 24 24"><circle cx="6" cy="12" r="1.5" fill="currentColor"></circle><circle cx="12" cy="12" r="1.5" fill="currentColor"></circle><circle cx="18" cy="12" r="1.5" fill="currentColor"></circle></svg>',
  outline: '<svg class="obs-icon" viewBox="0 0 24 24"><line x1="4" y1="6" x2="20" y2="6"></line><line x1="8" y1="12" x2="20" y2="12"></line><line x1="12" y1="18" x2="20" y2="18"></line></svg>',
  calendar: '<svg class="obs-icon" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="17" rx="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>',
  star: '<svg class="obs-icon" viewBox="0 0 24 24"><polygon points="12 2 15.1 8.3 22 9.3 17 14.1 18.2 21 12 17.7 5.8 21 7 14.1 2 9.3 8.9 8.3 12 2"></polygon></svg>',
  arrowLeft: '<svg class="obs-icon" viewBox="0 0 24 24"><polyline points="15 18 9 12 15 6"></polyline></svg>',
  arrowRight: '<svg class="obs-icon" viewBox="0 0 24 24"><polyline points="9 18 15 12 9 6"></polyline></svg>',
  command: '<svg class="obs-icon" viewBox="0 0 24 24"><path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z"></path></svg>',
  collapseAll: '<svg class="obs-icon" viewBox="0 0 24 24"><polyline points="7 9 12 4 17 9"></polyline><polyline points="7 15 12 20 17 15"></polyline></svg>',
  file: '<svg class="obs-icon" viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>',
  base: '<svg class="obs-icon" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"></rect><line x1="3" y1="10" x2="21" y2="10"></line><line x1="9" y1="10" x2="9" y2="20"></line></svg>',
  chevronRight: '<svg class="obs-icon" viewBox="0 0 24 24"><polyline points="9 18 15 12 9 6"></polyline></svg>',
  chevronDown: '<svg class="obs-icon" viewBox="0 0 24 24"><polyline points="6 9 12 15 18 9"></polyline></svg>',
  sidebar: '<svg class="obs-icon" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"></rect><line x1="9" y1="4" x2="9" y2="20"></line></svg>',
  external: '<svg class="obs-icon" viewBox="0 0 24 24"><path d="M14 3h7v7"></path><line x1="10" y1="14" x2="21" y2="3"></line><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"></path></svg>',
  trash: '<svg class="obs-icon" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>',
  refresh: '<svg class="obs-icon" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>',
  x: '<svg class="obs-icon" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>',
  link: '<svg class="obs-icon" viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>',
  zoomIn: '<svg class="obs-icon" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"></circle><line x1="20" y1="20" x2="16.2" y2="16.2"></line><line x1="11" y1="8" x2="11" y2="14"></line><line x1="8" y1="11" x2="14" y2="11"></line></svg>',
  zoomOut: '<svg class="obs-icon" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"></circle><line x1="20" y1="20" x2="16.2" y2="16.2"></line><line x1="8" y1="11" x2="14" y2="11"></line></svg>',
  reset: '<svg class="obs-icon" viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"></path><polyline points="3 3 3 8 8 8"></polyline></svg>',
  graph: '<svg class="obs-icon" viewBox="0 0 24 24"><circle cx="6" cy="12" r="2.5"></circle><circle cx="18" cy="6" r="2.5"></circle><circle cx="18" cy="18" r="2.5"></circle><line x1="8.2" y1="10.9" x2="15.8" y2="7.1"></line><line x1="8.2" y1="13.1" x2="15.8" y2="16.9"></line></svg>',
  edit: '<svg class="obs-icon" viewBox="0 0 24 24"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>',
  split: '<svg class="obs-icon" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"></rect><line x1="12" y1="4" x2="12" y2="20"></line></svg>',
  eye: '<svg class="obs-icon" viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"></path><circle cx="12" cy="12" r="3"></circle></svg>'
} as const

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function normalizeNotePath(raw: string): string {
  let clean = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '')
  clean = clean.replace(/\/+/g, '/')
  if (!clean) return ''
  if (!clean.toLowerCase().endsWith('.md')) {
    clean += '.md'
  }
  return clean
}

function splitPath(notePath: string): { folder: string; name: string; title: string } {
  const normalized = notePath.replace(/\\/g, '/')
  const idx = normalized.lastIndexOf('/')
  const folder = idx >= 0 ? normalized.slice(0, idx) : ''
  const name = idx >= 0 ? normalized.slice(idx + 1) : normalized
  const title = name.replace(/\.md$/i, '')
  return { folder, name, title }
}

function defaultNewNoteContent(notePath: string): string {
  const { title } = splitPath(notePath)
  return `# ${title}\n\n`
}

function pickInitialNote(snapshot: VaultSnapshot, preferredPath: string | null): string | null {
  if (!snapshot.notes.length) return null
  if (preferredPath) {
    const exact = snapshot.notes.find((n) => n.path === preferredPath)
    if (exact) return exact.path
    const lower = preferredPath.toLowerCase()
    const ci = snapshot.notes.find((n) => n.path.toLowerCase() === lower)
    if (ci) return ci.path
  }
  const home = snapshot.notes.find((n) => n.path.toLowerCase() === 'home.md' || n.name.toLowerCase() === 'home.md')
  if (home) return home.path
  const index = snapshot.notes.find(
    (n) => n.name.toLowerCase() === 'index.md' || n.name.toLowerCase() === 'readme.md'
  )
  if (index) return index.path
  return snapshot.notes[0]?.path ?? null
}

function buildExistingPathSet(snapshot: VaultSnapshot | null): Set<string> {
  const set = new Set<string>()
  if (!snapshot) return set
  for (const note of snapshot.notes) {
    const lowerPath = note.path.toLowerCase()
    const noExt = note.path.replace(/\.md$/i, '')
    const lowerNoExt = noExt.toLowerCase()
    const base = note.name.replace(/\.md$/i, '')
    set.add(note.path)
    set.add(lowerPath)
    set.add(noExt)
    set.add(lowerNoExt)
    set.add(note.name)
    set.add(note.name.toLowerCase())
    set.add(base)
    set.add(base.toLowerCase())
  }
  return set
}

function resolveWikilinkTarget(
  rawTarget: string,
  notes: NoteSummary[],
  currentFolder: string
): { resolvedPath: string | null; suggestedPath: string; displayLabel: string; heading?: string } {
  const beforeAlias = rawTarget.split('|')[0]?.trim() ?? ''
  const [rawLinkPart, headingPart] = beforeAlias.split('#')
  const linkBase = (rawLinkPart ?? '').split('^')[0]?.trim() ?? ''
  const heading = headingPart?.trim() || undefined

  if (!linkBase) {
    return { resolvedPath: null, suggestedPath: '', displayLabel: heading ? `#${heading}` : '', heading }
  }

  const clean = linkBase.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '')
  const withMd = clean.toLowerCase().endsWith('.md') ? clean : `${clean}.md`
  const lowerWithMd = withMd.toLowerCase()
  const lowerClean = clean.toLowerCase()

  // 1. Exact path match
  const exactPath = notes.find((n) => n.path === withMd)
  if (exactPath) {
    return { resolvedPath: exactPath.path, suggestedPath: exactPath.path, displayLabel: exactPath.title, heading }
  }

  // 2. Case-insensitive path match
  const ciPath = notes.find((n) => n.path.toLowerCase() === lowerWithMd)
  if (ciPath) {
    return { resolvedPath: ciPath.path, suggestedPath: ciPath.path, displayLabel: ciPath.title, heading }
  }

  // 3. Relative to current folder
  if (currentFolder && !clean.includes('/')) {
    const rel = `${currentFolder}/${withMd}`.toLowerCase()
    const relMatch = notes.find((n) => n.path.toLowerCase() === rel)
    if (relMatch) {
      return { resolvedPath: relMatch.path, suggestedPath: relMatch.path, displayLabel: relMatch.title, heading }
    }
  }

  // 4. Exact basename / title match
  const exactBase = notes.find(
    (n) => n.name === withMd || n.name.replace(/\.md$/i, '') === clean || n.title === clean
  )
  if (exactBase) {
    return { resolvedPath: exactBase.path, suggestedPath: exactBase.path, displayLabel: exactBase.title, heading }
  }

  // 5. Case-insensitive basename / title match
  const ciBase = notes.find(
    (n) =>
      n.name.toLowerCase() === lowerWithMd ||
      n.name.replace(/\.md$/i, '').toLowerCase() === lowerClean ||
      n.title.toLowerCase() === lowerClean
  )
  if (ciBase) {
    return { resolvedPath: ciBase.path, suggestedPath: ciBase.path, displayLabel: ciBase.title, heading }
  }

  const suggestedPath =
    !withMd.includes('/') && currentFolder ? `${currentFolder}/${withMd}` : withMd
  return {
    resolvedPath: null,
    suggestedPath,
    displayLabel: clean.replace(/\.md$/i, ''),
    heading
  }
}

function inspectEditorDocument(doc: EditorDocument): { isOvault: boolean; notePathHint?: string } {
  const ft = (doc.fileType ?? '').toLowerCase().replace(/^\./, '')
  if (ft === 'ovault') {
    const hint = extractOvaultHint(doc)
    return { isOvault: true, notePathHint: hint }
  }
  if (ft === 'md' || ft === 'markdown') {
    return { isOvault: false }
  }

  if (
    window.location.href.toLowerCase().includes('.ovault') ||
    document.title.toLowerCase().endsWith('.ovault')
  ) {
    return { isOvault: true, notePathHint: extractOvaultHint(doc) }
  }

  if (doc.content.kind === 'text') {
    const trimmed = doc.content.text.trim()
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const looksOvault =
            'obsidianStudio' in parsed ||
            'ovault' in parsed ||
            'vaultPath' in parsed ||
            'activeNotePath' in parsed ||
            'notePath' in parsed ||
            parsed.kind === 'ovault' ||
            parsed.kind === 'vault-studio' ||
            parsed.plugin === 'vault-studio'
          if (looksOvault) {
            const notePathHint =
              typeof parsed.activeNotePath === 'string'
                ? parsed.activeNotePath
                : typeof parsed.notePath === 'string'
                  ? parsed.notePath
                  : undefined
            return { isOvault: true, notePathHint }
          }
        }
      } catch {
        // Not valid JSON — treat as regular markdown
      }
    }
    if (trimmed.startsWith('<!-- ovault') || trimmed.startsWith('vault-studio:')) {
      return { isOvault: true }
    }
  }

  return { isOvault: false }
}

function extractOvaultHint(doc: EditorDocument): string | undefined {
  if (doc.content.kind !== 'text') return undefined
  const trimmed = doc.content.text.trim()
  if (!trimmed.startsWith('{')) return undefined
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    if (typeof parsed.activeNotePath === 'string' && parsed.activeNotePath.trim()) {
      return parsed.activeNotePath.trim()
    }
    if (typeof parsed.notePath === 'string' && parsed.notePath.trim()) {
      return parsed.notePath.trim()
    }
  } catch {
    return undefined
  }
  return undefined
}

function getWorkspaceDocTitle(content: string): string {
  const match = content.match(/^#\s+(.+)$/m)
  if (match && match[1]) {
    return match[1].trim()
  }
  return 'Workspace Markdown'
}

function scrollPreviewToHeading(container: HTMLElement, heading: string): void {
  const target = heading.trim().toLowerCase()
  if (!target) return
  const headings = container.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')
  for (const el of headings) {
    const text = (el.textContent ?? '').trim().toLowerCase()
    const slug = text.replace(/[^\w\s-가-힣]/g, '').replace(/\s+/g, '-')
    if (text === target || slug === target || el.id.toLowerCase() === target) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      return
    }
  }
}

export async function mountObsidianStudio(root: HTMLElement, options: MountOptions): Promise<void> {
  const orcaApi = window.orca
  const isPanel = options.mode === 'panel'

  const state: StudioState = {
    mode: options.mode,
    snapshot: null,
    loading: true,
    error: null,
    panelView: 'notes',
    editorView: 'split',
    lastEditorNoteView: 'split',
    lastPanelNoteView: 'preview',
    sidebarCollapsed: false,
    rightSidebarCollapsed: false,
    rightSidebarTab: 'backlinks',
    collapsedFolders: new Set<string>(),
    selectedFolder: null,
    searchQuery: '',
    activeTag: null,
    searchHits: null,
    activeSource: 'vault',
    activeNotePath: null,
    activeNoteDoc: null,
    content: '',
    dirty: false,
    saveStatus: 'idle',
    statusDetail: '',
    backlinksOpen: !isPanel,
    banner: null,
    hoveredGraphNode: null,
    hasWorkspaceDoc: false,
    docReadOnly: false,
    docContent: ''
  }

  let docSession: EditorSession<string> | null = null
  let graph: ObsidianGraph | null = null
  let graphResizeObserver: ResizeObserver | null = null
  let shellResizeObserver: ResizeObserver | null = null
  let panelLiveEditor: LivePreviewEditor | null = null
  let paneWorkspace: PaneWorkspace | null = null
  let workspaceLayout: WorkspaceLayout = createInitialLayout()
  let responsiveSidebars: ResponsiveSidebarState = createResponsiveSidebarState(0)

  interface NoteBuffer {
    path: string
    doc: NoteDocument | null
    content: string
    dirty: boolean
    loading: boolean
    saveTimer: number | null
  }
  const noteBuffers = new Map<string, NoteBuffer>()
  const baseBuffers = new Map<
    string,
    { path: string; content: string; loading: boolean; saveTimer: number | null }
  >()
  let bookmarks: string[] = []
  const navHistory: string[] = []
  let navIndex = -1
  let isNavTraversing = false
  let navBackBtn: HTMLButtonElement | null = null
  let navForwardBtn: HTMLButtonElement | null = null
  let bookmarkToggleBtn: HTMLButtonElement | null = null

  let saveTimer: number | null = null
  let previewTimer: number | null = null
  let searchTimer: number | null = null
  let refreshTimer: number | null = null
  let toastTimer: number | null = null
  let syncedBadgeTimer: number | null = null
  let searchRequestSeq = 0
  let noteLoadSeq = 0
  const ownWrites = new Map<string, number>()
  const disposables: Disposable[] = []

  // ============================================================================
  // Build Persistent Shell DOM
  // ============================================================================

  root.innerHTML = ''

  const shell = document.createElement('div')
  shell.className = `obs-shell ${isPanel ? 'obs-mode-panel' : 'obs-mode-editor'}`

  // --- Explorer elements (used inside left sidebar in editor mode, or Notes tab in panel mode) ---
  const searchBox = document.createElement('div')
  searchBox.className = 'obs-search-box'
  searchBox.innerHTML = `<span class="obs-search-icon">${ICONS.search}</span>`
  const searchInput = document.createElement('input')
  searchInput.type = 'text'
  searchInput.className = 'obs-search-input'
  searchInput.placeholder = 'Search notes, #tags, links...'
  searchInput.setAttribute('aria-label', 'Search vault notes')
  const searchClearBtn = document.createElement('button')
  searchClearBtn.type = 'button'
  searchClearBtn.className = 'obs-search-clear obs-hidden'
  searchClearBtn.title = 'Clear search'
  searchClearBtn.innerHTML = ICONS.x
  searchBox.append(searchInput, searchClearBtn)

  const tagStrip = document.createElement('div')
  tagStrip.className = 'obs-tag-strip obs-hidden'

  const workspaceDocBtn = document.createElement('button')
  workspaceDocBtn.type = 'button'
  workspaceDocBtn.className = 'obs-workspace-doc-btn obs-hidden'
  workspaceDocBtn.innerHTML = `${ICONS.file}<span class="obs-tree-label">Workspace Markdown</span><span class="obs-source-pill">File</span>`

  const treeScroll = document.createElement('div')
  treeScroll.className = 'obs-tree-scroll'

  const explorerFooter = document.createElement('div')
  explorerFooter.className = 'obs-sidebar-footer'
  const explorerMeta = document.createElement('div')
  explorerMeta.className = 'obs-sidebar-meta'
  const vaultPathLabel = document.createElement('div')
  vaultPathLabel.className = 'obs-vault-path'
  explorerFooter.append(explorerMeta, vaultPathLabel)

  // --- Status Pill ---
  const statusEl = document.createElement('span')
  statusEl.className = 'obs-status obs-hidden'
  statusEl.innerHTML = '<span class="obs-status-dot"></span><span class="obs-status-text"></span>'
  const statusTextEl = statusEl.querySelector<HTMLElement>('.obs-status-text')!

  // --- Breadcrumb ---
  const crumbEl = document.createElement('div')
  crumbEl.className = 'obs-note-crumb'

  // --- Inline Action Banner Slot ---
  const bannerSlot = document.createElement('div')
  bannerSlot.className = 'obs-banner-slot'

  // --- Delete button ---
  const deleteNoteBtn = document.createElement('button')
  deleteNoteBtn.type = 'button'
  deleteNoteBtn.className = 'obs-btn obs-btn-ghost obs-btn-icon'
  deleteNoteBtn.title = 'Delete current note'
  deleteNoteBtn.innerHTML = ICONS.trash

  // --- New Note button ---
  const newNoteBtn = document.createElement('button')
  newNoteBtn.type = 'button'
  newNoteBtn.className = 'obs-btn'
  newNoteBtn.title = 'Create a new note'
  newNoteBtn.innerHTML = `${ICONS.plus}<span>New</span>`

  // --- Refresh button ---
  const refreshBtn = document.createElement('button')
  refreshBtn.type = 'button'
  refreshBtn.className = 'obs-btn obs-btn-ghost obs-btn-icon'
  refreshBtn.title = 'Refresh vault'
  refreshBtn.innerHTML = ICONS.refresh

  // --- Mode switcher buttons ---
  const viewSwitchButtons = new Map<string, HTMLButtonElement>()

  function makeSegButton(key: string, label: string, iconHtml: string): HTMLButtonElement {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'obs-seg-btn'
    btn.dataset.view = key
    btn.innerHTML = `${iconHtml}<span>${label}</span>`
    viewSwitchButtons.set(key, btn)
    return btn
  }

  // --- Main Workspace Panes ---
  const stage = document.createElement('div')
  stage.className = 'obs-stage'

  const panelExplorerWrap = document.createElement('div')
  panelExplorerWrap.className = 'obs-panel-explorer obs-hidden'

  const noteWorkspace = document.createElement('div')
  noteWorkspace.className = 'obs-note-workspace'

  const panelNoteBar = document.createElement('div')
  panelNoteBar.className = 'obs-panel-note-bar obs-hidden'

  const panes = document.createElement('div')
  panes.className = 'obs-panes'

  const editorPane = document.createElement('div')
  editorPane.className = 'obs-editor-pane'
  const panelLiveHost = document.createElement('div')
  panelLiveHost.className = 'obs-preview-inner obs-live-host'
  editorPane.appendChild(panelLiveHost)

  const paneWorkspaceHost = document.createElement('div')
  paneWorkspaceHost.className = 'obs-pane-root obs-hidden'

  const previewPane = document.createElement('div')
  previewPane.className = 'obs-preview-pane'
  const previewInner = document.createElement('div')
  previewInner.className = 'obs-preview-inner'
  const frontmatterWrap = document.createElement('div')
  frontmatterWrap.className = 'obs-frontmatter-wrap'
  const markdownBody = document.createElement('div')
  markdownBody.className = 'obs-markdown'
  previewInner.append(frontmatterWrap, markdownBody)
  previewPane.appendChild(previewInner)

  panes.append(editorPane, previewPane)

  // --- Collapsible Backlinks Footer ---
  const backlinksWrap = document.createElement('div')
  backlinksWrap.className = 'obs-backlinks'
  const backlinksToggle = document.createElement('button')
  backlinksToggle.type = 'button'
  backlinksToggle.className = 'obs-backlinks-toggle'
  const backlinksList = document.createElement('div')
  backlinksList.className = 'obs-backlinks-list'
  backlinksWrap.append(backlinksToggle, backlinksList)

  noteWorkspace.append(panelNoteBar, panes, backlinksWrap)

  // --- Empty / Missing Vault State ---
  const emptyState = document.createElement('div')
  emptyState.className = 'obs-empty-state obs-hidden'

  // --- Interactive Graph Stage ---
  const graphStage = document.createElement('div')
  graphStage.className = 'obs-graph-stage obs-hidden'
  const graphCanvas = document.createElement('canvas')
  graphCanvas.className = 'obs-graph-canvas'
  const graphHudTopLeft = document.createElement('div')
  graphHudTopLeft.className = 'obs-graph-hud-top-left'
  const graphControls = document.createElement('div')
  graphControls.className = 'obs-graph-controls'
  const zoomInBtn = document.createElement('button')
  zoomInBtn.type = 'button'
  zoomInBtn.className = 'obs-btn obs-btn-ghost obs-btn-icon'
  zoomInBtn.title = 'Zoom in'
  zoomInBtn.innerHTML = ICONS.zoomIn
  const zoomOutBtn = document.createElement('button')
  zoomOutBtn.type = 'button'
  zoomOutBtn.className = 'obs-btn obs-btn-ghost obs-btn-icon'
  zoomOutBtn.title = 'Zoom out'
  zoomOutBtn.innerHTML = ICONS.zoomOut
  const zoomResetBtn = document.createElement('button')
  zoomResetBtn.type = 'button'
  zoomResetBtn.className = 'obs-btn obs-btn-ghost obs-btn-icon'
  zoomResetBtn.title = 'Reset graph view'
  zoomResetBtn.innerHTML = ICONS.reset
  graphControls.append(zoomInBtn, zoomOutBtn, zoomResetBtn)

  const graphHoverCard = document.createElement('div')
  graphHoverCard.className = 'obs-graph-hover obs-hidden'

  graphStage.append(graphCanvas, graphHudTopLeft, graphControls, graphHoverCard)

  stage.append(panelExplorerWrap, noteWorkspace, paneWorkspaceHost, graphStage, emptyState)

  // --- Toast Notification ---
  const toastEl = document.createElement('div')
  toastEl.className = 'obs-toast'

  // --- Assemble Mode-Specific Layout ---
  let openInTabBtn: HTMLButtonElement | null = null
  let sidebarToggleBtn: HTMLButtonElement | null = null
  let rightSidebarToggleBtn: HTMLButtonElement | null = null
  let rightSidebarBody: HTMLDivElement | null = null
  let rightBacklinksCountEl: HTMLSpanElement | null = null
  let localGraph: ObsidianGraph | null = null
  let localGraphRO: ResizeObserver | null = null
  const rightSidebarTabButtons = new Map<RightSidebarTab, HTMLButtonElement>()

  if (isPanel) {
    const panelHeader = document.createElement('div')
    panelHeader.className = 'obs-panel-header'

    const topRow = document.createElement('div')
    topRow.className = 'obs-panel-row'
    const brand = document.createElement('div')
    brand.className = 'obs-brand'
    brand.innerHTML = `<span class="obs-brand-gem">${ICONS.graph}</span><span class="obs-brand-title">Vault Studio</span>`

    const actions = document.createElement('div')
    actions.className = 'obs-sidebar-actions'
    openInTabBtn = document.createElement('button')
    openInTabBtn.type = 'button'
    openInTabBtn.className = 'obs-btn obs-btn-accent'
    openInTabBtn.title = 'Open Vault Studio in an Orca main tab'
    openInTabBtn.innerHTML = `${ICONS.external}<span>Open in Tab</span>`
    actions.append(newNoteBtn, openInTabBtn)
    topRow.append(brand, actions)

    const tabsRow = document.createElement('div')
    tabsRow.className = 'obs-segmented obs-panel-tabs'
    tabsRow.append(
      makeSegButton('notes', 'Notes', ICONS.folder),
      makeSegButton('edit', 'Edit', ICONS.edit),
      makeSegButton('preview', 'Preview', ICONS.eye),
      makeSegButton('graph', 'Graph', ICONS.graph)
    )

    panelHeader.append(topRow, searchBox, tabsRow)

    // Panel Notes explorer contents
    const panelTagWrap = document.createElement('div')
    panelTagWrap.className = 'obs-explorer-controls'
    panelTagWrap.appendChild(tagStrip)
    panelExplorerWrap.append(panelTagWrap, treeScroll, explorerFooter)

    // Panel active note sub-bar
    const panelNoteBarRight = document.createElement('div')
    panelNoteBarRight.className = 'obs-sidebar-actions'
    panelNoteBarRight.append(statusEl, deleteNoteBtn)
    panelNoteBar.append(crumbEl, panelNoteBarRight)

    shell.append(panelHeader, bannerSlot, stage, toastEl)
  } else {
    // Editor 3-region layout: Left Collapsible Explorer + Center Workspace
    const sidebar = document.createElement('aside')
    sidebar.className = 'obs-sidebar'

    const sidebarHeader = document.createElement('div')
    sidebarHeader.className = 'obs-sidebar-header'
    const brand = document.createElement('div')
    brand.className = 'obs-brand'
    brand.innerHTML = `<span class="obs-brand-gem">${ICONS.graph}</span><span class="obs-brand-title">Vault Studio</span>`
    const sidebarActions = document.createElement('div')
    sidebarActions.className = 'obs-sidebar-actions'
    const newFolderBtn = document.createElement('button')
    newFolderBtn.type = 'button'
    newFolderBtn.className = 'obs-btn obs-btn-ghost obs-btn-icon'
    newFolderBtn.title = 'New Folder'
    newFolderBtn.innerHTML = ICONS.folderPlus
    newFolderBtn.addEventListener('click', () => {
      state.banner = { kind: 'new-folder', parentFolder: state.selectedFolder ?? '' }
      renderBanner()
    })

    const collapseAllBtn = document.createElement('button')
    collapseAllBtn.type = 'button'
    collapseAllBtn.className = 'obs-btn obs-btn-ghost obs-btn-icon'
    collapseAllBtn.title = 'Collapse / Expand All Folders'
    collapseAllBtn.innerHTML = ICONS.collapseAll
    collapseAllBtn.addEventListener('click', () => {
      const allFolders = collectAllFolderPaths(state.snapshot?.tree ?? [])
      if (state.collapsedFolders.size >= allFolders.length && allFolders.length > 0) {
        state.collapsedFolders.clear()
      } else {
        for (const f of allFolders) state.collapsedFolders.add(f)
      }
      renderExplorer()
    })

    const dailyNoteBtn = document.createElement('button')
    dailyNoteBtn.type = 'button'
    dailyNoteBtn.className = 'obs-btn obs-btn-ghost obs-btn-icon'
    dailyNoteBtn.title = "Open Today's Daily Note"
    dailyNoteBtn.innerHTML = ICONS.calendar
    dailyNoteBtn.addEventListener('click', () => {
      void openDailyNote()
    })

    sidebarActions.append(dailyNoteBtn, newFolderBtn, collapseAllBtn, refreshBtn)
    sidebarHeader.append(brand, sidebarActions)

    const explorerControls = document.createElement('div')
    explorerControls.className = 'obs-explorer-controls'
    explorerControls.append(searchBox, tagStrip)

    sidebar.append(sidebarHeader, explorerControls, workspaceDocBtn, treeScroll, explorerFooter)

    const main = document.createElement('main')
    main.className = 'obs-main'

    const topbar = document.createElement('header')
    topbar.className = 'obs-topbar'

    const topbarLeft = document.createElement('div')
    topbarLeft.className = 'obs-topbar-left'
    sidebarToggleBtn = document.createElement('button')
    sidebarToggleBtn.type = 'button'
    sidebarToggleBtn.className = 'obs-btn obs-btn-ghost obs-btn-icon'
    sidebarToggleBtn.title = 'Toggle Vault Explorer'
    sidebarToggleBtn.innerHTML = ICONS.sidebar
    navBackBtn = document.createElement('button')
    navBackBtn.type = 'button'
    navBackBtn.className = 'obs-btn obs-btn-ghost obs-btn-icon'
    navBackBtn.title = 'Navigate Back (Cmd/Ctrl+[)'
    navBackBtn.innerHTML = ICONS.arrowLeft
    navBackBtn.disabled = true
    navBackBtn.addEventListener('click', () => navigateHistory(-1))

    navForwardBtn = document.createElement('button')
    navForwardBtn.type = 'button'
    navForwardBtn.className = 'obs-btn obs-btn-ghost obs-btn-icon'
    navForwardBtn.title = 'Navigate Forward (Cmd/Ctrl+])'
    navForwardBtn.innerHTML = ICONS.arrowRight
    navForwardBtn.disabled = true
    navForwardBtn.addEventListener('click', () => navigateHistory(1))

    const makeSep = () => {
      const sep = document.createElement('span')
      sep.className = 'obs-topbar-sep'
      sep.setAttribute('aria-hidden', 'true')
      return sep
    }

    topbarLeft.append(sidebarToggleBtn, makeSep(), navBackBtn, navForwardBtn, makeSep(), crumbEl)

    const topbarRight = document.createElement('div')
    topbarRight.className = 'obs-topbar-right'
    rightSidebarToggleBtn = document.createElement('button')
    rightSidebarToggleBtn.type = 'button'
    rightSidebarToggleBtn.className = 'obs-btn obs-btn-ghost obs-right-sidebar-toggle'
    rightSidebarToggleBtn.title = 'Toggle Right Sidebar (Backlinks · Outline · Local Graph)'
    rightSidebarToggleBtn.innerHTML = `${ICONS.link}<span class="obs-backlinks-count">0</span>`
    rightBacklinksCountEl = rightSidebarToggleBtn.querySelector('.obs-backlinks-count')
    rightSidebarToggleBtn.addEventListener('click', () => {
      setRightSidebar(!state.rightSidebarCollapsed)
    })

    const quickSwitchBtn = document.createElement('button')
    quickSwitchBtn.type = 'button'
    quickSwitchBtn.className = 'obs-btn obs-btn-ghost obs-btn-icon'
    quickSwitchBtn.title = 'Quick Switcher (Cmd/Ctrl+O)'
    quickSwitchBtn.innerHTML = ICONS.search
    quickSwitchBtn.addEventListener('click', () => openQuickSwitcher())

    bookmarkToggleBtn = document.createElement('button')
    bookmarkToggleBtn.type = 'button'
    bookmarkToggleBtn.className = 'obs-btn obs-btn-ghost obs-btn-icon'
    bookmarkToggleBtn.title = 'Bookmark current note'
    bookmarkToggleBtn.innerHTML = ICONS.star
    bookmarkToggleBtn.addEventListener('click', () => {
      if (state.activeSource === 'vault' && state.activeNotePath) {
        toggleBookmark(state.activeNotePath)
      }
    })

    const cmdPaletteBtn = document.createElement('button')
    cmdPaletteBtn.type = 'button'
    cmdPaletteBtn.className = 'obs-btn obs-btn-ghost obs-btn-icon'
    cmdPaletteBtn.title = 'Command Palette (Cmd/Ctrl+P)'
    cmdPaletteBtn.innerHTML = ICONS.command
    cmdPaletteBtn.addEventListener('click', () => openCommandPalette())

    topbarRight.append(
      quickSwitchBtn,
      makeSep(),
      cmdPaletteBtn,
      makeSep(),
      bookmarkToggleBtn,
      makeSep(),
      rightSidebarToggleBtn,
      makeSep(),
      statusEl,
      deleteNoteBtn
    )

    topbar.append(topbarLeft, topbarRight)
    main.append(topbar, bannerSlot, stage)

    // --- Obsidian-style Right Sidebar (Backlinks / Outline / Local Graph) ---
    const rightSidebar = document.createElement('aside')
    rightSidebar.className = 'obs-right-sidebar'

    const rightHeader = document.createElement('div')
    rightHeader.className = 'obs-right-sidebar-header'

    const rightTabs = document.createElement('div')
    rightTabs.className = 'obs-right-sidebar-tabs'

    const makeRightTab = (tabKey: RightSidebarTab, label: string, iconHtml: string) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = `obs-right-sidebar-tab${state.rightSidebarTab === tabKey ? ' is-active' : ''}`
      btn.title = label
      btn.innerHTML = `${iconHtml}<span>${label}</span>`
      btn.addEventListener('click', () => {
        state.rightSidebarTab = tabKey
        for (const [k, b] of rightSidebarTabButtons.entries()) {
          b.classList.toggle('is-active', k === tabKey)
        }
        renderRightSidebar()
      })
      rightSidebarTabButtons.set(tabKey, btn)
      return btn
    }

    rightTabs.append(
      makeRightTab('backlinks', 'Links', ICONS.link),
      makeRightTab('outline', 'Outline', ICONS.outline),
      makeRightTab('local-graph', 'Local', ICONS.graph)
    )
    rightHeader.appendChild(rightTabs)

    const rightCloseBtn = document.createElement('button')
    rightCloseBtn.type = 'button'
    rightCloseBtn.className = 'obs-btn obs-btn-ghost obs-btn-icon'
    rightCloseBtn.title = 'Collapse right sidebar'
    rightCloseBtn.innerHTML = ICONS.x
    rightCloseBtn.addEventListener('click', () => {
      setRightSidebar(true)
    })
    rightHeader.appendChild(rightCloseBtn)

    rightSidebarBody = document.createElement('div')
    rightSidebarBody.className = 'obs-right-sidebar-body'

    rightSidebar.append(rightHeader, rightSidebarBody)

    shell.append(sidebar, main, rightSidebar, toastEl)
  }

  root.appendChild(shell)

  const getShellWidth = (): number => {
    const measured = shell.clientWidth || root.clientWidth || window.innerWidth || 0
    return Number.isFinite(measured) && measured > 0 ? measured : 0
  }

  const syncSidebarStateFromResponsive = (): void => {
    state.sidebarCollapsed = responsiveSidebars.leftCollapsed
    state.rightSidebarCollapsed = responsiveSidebars.rightCollapsed
  }

  const scheduleSidebarGraphResize = (): void => {
    window.setTimeout(() => {
      graph?.resize()
      paneWorkspace?.resizeGraphs()
    }, 180)
  }

  const setLeftSidebar = (collapsed: boolean): void => {
    responsiveSidebars = setSidebarCollapsed(responsiveSidebars, 'left', collapsed, getShellWidth())
    syncSidebarStateFromResponsive()
    renderViewChrome()
    scheduleSidebarGraphResize()
  }

  const setRightSidebar = (collapsed: boolean): void => {
    responsiveSidebars = setSidebarCollapsed(
      responsiveSidebars,
      'right',
      collapsed,
      getShellWidth()
    )
    syncSidebarStateFromResponsive()
    renderViewChrome()
    scheduleSidebarGraphResize()
  }

  const handleViewportResize = (): void => {
    if (isPanel) return
    const width = getShellWidth()
    const { next, changed } = applyViewportWidth(responsiveSidebars, width)
    if (!changed) return
    responsiveSidebars = next
    syncSidebarStateFromResponsive()
    renderViewChrome()
    scheduleSidebarGraphResize()
  }

  if (!isPanel) {
    responsiveSidebars = createResponsiveSidebarState(getShellWidth())
    syncSidebarStateFromResponsive()
    if (typeof ResizeObserver !== 'undefined') {
      shellResizeObserver = new ResizeObserver(() => {
        handleViewportResize()
      })
      shellResizeObserver.observe(shell)
    }
    window.addEventListener('resize', handleViewportResize)
  }

  // --- Mount LivePreviewEditor for Panel Edit View ---
  if (isPanel) {
    panelLiveEditor = new LivePreviewEditor(
      panelLiveHost,
      {
        onChange: (nextContent) => {
          handleContentEdit(nextContent)
        },
        onWikilinkClick: (target, heading) => {
          handleWikilinkNavigation(target, heading)
        },
        onTagClick: (tag) => {
          toggleTagFilter(tag)
        },
        onSaveShortcut: () => {
          void saveCurrentNote()
        },
        getAutocompleteData: () => ({
          notes: (state.snapshot?.notes ?? []).map((n) => ({
            title: n.title,
            path: n.path,
            folder: n.folder
          })),
          tags: (state.snapshot?.tags ?? []).map((t) => t.tag)
        })
      },
      {
        existingPaths: buildExistingPathSet(state.snapshot),
        readOnly: false
      }
    )
  } else {
    // --- Mount Multi-Pane Drag-and-Drop Workspace for Editor Mode ---
    paneWorkspace = new PaneWorkspace(paneWorkspaceHost, {
      getNoteData: (tab) => {
        if (tab.kind === 'document') {
          return {
            content: state.docContent,
            dirty: state.dirty && state.activeSource === 'document',
            readOnly: state.docReadOnly,
            loading: false,
            backlinks: []
          }
        }
        const path = tab.notePath ?? ''
        const buf = noteBuffers.get(path)
        const summary = state.snapshot?.notes.find((n) => n.path === path)
        const blPaths = buf?.doc?.backlinks ?? summary?.backlinks ?? []
        const backlinks = blPaths
          .map((p) => state.snapshot?.notes.find((n) => n.path === p))
          .filter((n): n is NoteSummary => Boolean(n))
        return {
          content: buf?.content ?? '',
          dirty: buf?.dirty ?? false,
          readOnly: false,
          loading: buf?.loading ?? false,
          backlinks
        }
      },
      getSnapshot: () => state.snapshot,
      getExistingPaths: () => buildExistingPathSet(state.snapshot),
      getGraphFilter: () => ({ searchQuery: state.searchQuery, activeTag: state.activeTag }),
      onFocusLeaf: (leafId) => {
        workspaceLayout = { ...workspaceLayout, activeLeafId: leafId }
        syncStateFromActivePane()
        renderEditorWorkspace()
      },
      onSelectTab: (leafId, tabId) => {
        workspaceLayout = setActiveTab(workspaceLayout, leafId, tabId)
        syncStateFromActivePane()
        renderEditorWorkspace()
      },
      onCloseTab: (leafId, tabId) => {
        const leaf = findLeaf(workspaceLayout.root, leafId)
        const closing = leaf?.tabs.find((t) => t.id === tabId)
        if (closing?.kind === 'note' && closing.notePath) {
          const buf = noteBuffers.get(closing.notePath)
          if (buf?.dirty) void saveNoteBuffer(closing.notePath)
        }
        workspaceLayout = closeTab(workspaceLayout, leafId, tabId)
        syncStateFromActivePane()
        renderEditorWorkspace()
      },
      onSetTabViewMode: (leafId, tabId, viewMode) => {
        workspaceLayout = setTabViewMode(workspaceLayout, leafId, tabId, viewMode)
        renderEditorWorkspace()
      },
      onDropOnLeaf: (payload, targetLeafId, zone) => {
        handleDropOnPane(payload, targetLeafId, zone)
      },
      onSplitRatioChange: (splitId, ratio) => {
        workspaceLayout = setSplitRatio(workspaceLayout, splitId, ratio)
      },
      onEditContent: (tab, nextContent, sourceLeafId) => {
        if (tab.kind === 'document') {
          if (state.docReadOnly) return
          state.docContent = nextContent
          state.content = nextContent
          state.dirty = true
          docSession?.change(nextContent)
          setStatus('unsaved')
          renderBreadcrumb()
          scheduleAutoSave()
          paneWorkspace?.syncTabContent({ kind: 'document' }, sourceLeafId)
          return
        }
        if (tab.kind === 'note' && tab.notePath) {
          const path = tab.notePath
          const buf = ensureNoteBuffer(path)
          buf.content = nextContent
          buf.dirty = true
          if (state.activeSource === 'vault' && state.activeNotePath === path) {
            state.content = nextContent
            state.dirty = true
          }
          setStatus('unsaved')
          scheduleBufferAutoSave(path)
          paneWorkspace?.syncTabContent({ kind: 'note', notePath: path }, sourceLeafId)
          paneWorkspace?.syncDirtyIndicators()
        }
      },
      onWikilinkClick: (target, heading, leafId) => {
        workspaceLayout = { ...workspaceLayout, activeLeafId: leafId }
        handleWikilinkNavigation(target, heading)
      },
      onTagClick: (tag) => {
        toggleTagFilter(tag)
      },
      onGraphNodeSelect: (nodeId, unresolved, leafId) => {
        workspaceLayout = { ...workspaceLayout, activeLeafId: leafId }
        handleGraphNodeSelect(nodeId, unresolved)
      },
      onSaveShortcut: () => {
        void saveCurrentNote()
      },
      onNewNoteClick: () => {
        openNewNoteBanner()
      },
      onOpenNewTab: (leafId) => {
        workspaceLayout = openTabInLeaf(workspaceLayout, leafId, {
          kind: 'new-tab',
          title: 'New Tab',
          viewMode: 'edit'
        })
        syncStateFromActivePane()
        renderEditorWorkspace()
      },
      onNewTabCreateNote: (leafId, tabId) => {
        void createBlankNoteInLeaf(leafId, undefined, tabId)
      },
      onNewTabOpenGraph: (leafId, tabId) => {
        workspaceLayout = replaceTabInLeaf(workspaceLayout, leafId, tabId, {
          kind: 'graph',
          title: 'Graph View',
          viewMode: 'preview'
        })
        syncStateFromActivePane()
        renderEditorWorkspace()
      },
      onNewTabCreateBase: (leafId, tabId) => {
        void createBaseInLeaf(leafId, undefined, tabId)
      },
      onNewTabOpenNote: (leafId, tabId, notePath) => {
        const { title } = splitPath(notePath)
        const displayTitle = state.snapshot?.notes.find((n) => n.path === notePath)?.title || title
        workspaceLayout = replaceTabInLeaf(workspaceLayout, leafId, tabId, {
          kind: 'note',
          notePath,
          title: displayTitle,
          viewMode: 'edit'
        })
        syncStateFromActivePane()
        renderEditorWorkspace()
        void loadNoteBuffer(notePath)
      },
      getBaseData: (basePath) => {
        const buf = baseBuffers.get(basePath)
        return { content: buf?.content ?? '', loading: buf?.loading ?? false }
      },
      onBaseConfigChange: (basePath, nextYaml) => {
        let buf = baseBuffers.get(basePath)
        if (!buf) {
          buf = { path: basePath, content: nextYaml, loading: false, saveTimer: null }
          baseBuffers.set(basePath, buf)
        }
        buf.content = nextYaml
        if (buf.saveTimer !== null) window.clearTimeout(buf.saveTimer)
        buf.saveTimer = window.setTimeout(() => {
          if (!buf) return
          buf.saveTimer = null
          recordOwnWrite(basePath)
          void orcaApi.plugin
            .request('base.write', { path: basePath, content: buf.content })
            .then(() => setStatus('saved'))
            .catch((err: unknown) => {
              setStatus('error', err instanceof Error ? err.message : 'Base save failed')
            })
        }, 400)
      },
      onBaseCreateNote: (leafId, folder) => {
        void createBlankNoteInLeaf(leafId, folder)
      }
    })
  }

  // ============================================================================
  // UI Feedback Helpers
  // ============================================================================

  function showToast(message: string): void {
    toastEl.textContent = message
    toastEl.classList.add('is-visible')
    if (toastTimer !== null) window.clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => {
      toastEl.classList.remove('is-visible')
    }, 2400)
  }

  function setStatus(status: SaveStatus, detail = ''): void {
    state.saveStatus = status
    state.statusDetail = detail
    renderStatus()
  }

  function renderStatus(): void {
    statusEl.className = 'obs-status'
    if (state.saveStatus === 'idle') {
      statusEl.classList.add('obs-hidden')
      return
    }
    statusEl.classList.add(`is-${state.saveStatus}`)
    const labels: Record<Exclude<SaveStatus, 'idle'>, string> = {
      saved: 'Saved',
      unsaved: 'Unsaved',
      saving: 'Saving…',
      synced: 'Synced from MCP',
      error: state.statusDetail || 'Save failed',
      readonly: 'Read-only'
    }
    statusTextEl.textContent = labels[state.saveStatus]
    statusEl.title = state.statusDetail || labels[state.saveStatus]
  }

  function markSyncedFromMcp(): void {
    setStatus('synced', 'Updated from disk / MCP')
    if (syncedBadgeTimer !== null) window.clearTimeout(syncedBadgeTimer)
    syncedBadgeTimer = window.setTimeout(() => {
      if (state.saveStatus === 'synced' && !state.dirty) {
        setStatus('saved')
      }
    }, 4500)
  }

  function recordOwnWrite(path: string): void {
    ownWrites.set(path, Date.now())
  }

  function isOwnRecentWrite(path?: string): boolean {
    if (!path) return false
    const ts = ownWrites.get(path)
    if (!ts) return false
    if (Date.now() - ts < OWN_WRITE_SUPPRESS_MS) {
      return true
    }
    ownWrites.delete(path)
    return false
  }

  // ============================================================================
  // Rendering Functions (Targeted DOM Updates)
  // ============================================================================

  function getActiveView(): PanelView | EditorView {
    return isPanel ? state.panelView : state.editorView
  }

  function renderBreadcrumb(): void {
    if (state.activeSource === 'document' && state.hasWorkspaceDoc) {
      const title = getWorkspaceDocTitle(state.content)
      crumbEl.innerHTML = `<span class="obs-crumb-title">${escapeHtml(title)}</span><span class="obs-source-pill">Workspace .md</span>`
      deleteNoteBtn.disabled = true
      deleteNoteBtn.classList.add('obs-hidden')
      return
    }

    if (!state.activeNotePath) {
      crumbEl.innerHTML = '<span class="obs-crumb-folder">No note selected</span>'
      deleteNoteBtn.disabled = true
      deleteNoteBtn.classList.add('obs-hidden')
      return
    }

    const { folder, title } = splitPath(state.activeNotePath)
    const displayTitle = state.activeNoteDoc?.title || title
    crumbEl.innerHTML = folder
      ? `<span class="obs-crumb-folder" title="${escapeHtml(folder)}">${escapeHtml(folder)}</span><span class="obs-crumb-sep">/</span><span class="obs-crumb-title" title="${escapeHtml(state.activeNotePath)}">${escapeHtml(displayTitle)}</span>`
      : `<span class="obs-crumb-title" title="${escapeHtml(state.activeNotePath)}">${escapeHtml(displayTitle)}</span>`
    deleteNoteBtn.disabled = false
    deleteNoteBtn.classList.remove('obs-hidden')
  }

  // ============================================================================
  // Multi-Pane Buffers & Layout Helpers (Editor Mode)
  // ============================================================================

  function ensureNoteBuffer(path: string): NoteBuffer {
    let buf = noteBuffers.get(path)
    if (!buf) {
      buf = {
        path,
        doc: null,
        content: '',
        dirty: false,
        loading: false,
        saveTimer: null
      }
      noteBuffers.set(path, buf)
    }
    return buf
  }

  async function loadNoteBuffer(path: string): Promise<NoteBuffer | null> {
    const buf = ensureNoteBuffer(path)
    if (buf.doc && !buf.loading) return buf
    buf.loading = true
    renderEditorWorkspace()
    try {
      const doc = await orcaApi.plugin.request('note.read', { path })
      buf.doc = doc
      buf.content = doc.content
      buf.dirty = false
      buf.loading = false
      syncStateFromActivePane()
      renderEditorWorkspace()
      return buf
    } catch (err: unknown) {
      buf.loading = false
      const message = err instanceof Error ? err.message : String(err)
      setStatus('error', message)
      showToast(`Could not open ${path}`)
      renderEditorWorkspace()
      return null
    }
  }

  async function saveNoteBuffer(path: string): Promise<void> {
    const buf = noteBuffers.get(path)
    if (!buf) return
    if (buf.saveTimer !== null) {
      window.clearTimeout(buf.saveTimer)
      buf.saveTimer = null
    }
    const contentToSave = buf.content
    if (state.activeSource === 'vault' && state.activeNotePath === path) {
      setStatus('saving')
    }
    recordOwnWrite(path)
    try {
      const res = await orcaApi.plugin.request('note.write', { path, content: contentToSave })
      if (buf.content === contentToSave) {
        buf.dirty = false
        if (buf.doc) {
          buf.doc = { ...buf.doc, content: contentToSave, updatedAt: res.updatedAt }
        }
        if (state.activeSource === 'vault' && state.activeNotePath === path) {
          state.dirty = false
          state.activeNoteDoc = buf.doc
          setStatus('saved')
        }
        paneWorkspace?.syncDirtyIndicators()
      } else {
        scheduleBufferAutoSave(path)
      }
    } catch (err: unknown) {
      setStatus('error', err instanceof Error ? err.message : 'Save failed')
    }
  }

  function scheduleBufferAutoSave(path: string): void {
    const buf = ensureNoteBuffer(path)
    if (buf.saveTimer !== null) window.clearTimeout(buf.saveTimer)
    buf.saveTimer = window.setTimeout(() => {
      buf.saveTimer = null
      void saveNoteBuffer(path)
    }, AUTO_SAVE_DELAY_MS)
  }

  function getActivePaneTab(): TabItem | null {
    if (isPanel) return null
    const leaf = findLeaf(workspaceLayout.root, workspaceLayout.activeLeafId)
    if (!leaf) return null
    return leaf.tabs.find((t) => t.id === leaf.activeTabId) ?? leaf.tabs[0] ?? null
  }

  function syncStateFromActivePane(): void {
    if (isPanel) return
    const activeTab = getActivePaneTab()
    if (!activeTab) {
      state.activeSource = 'vault'
      state.activeNotePath = null
      state.activeNoteDoc = null
      state.content = ''
      state.dirty = false
      setStatus('idle')
    } else if (activeTab.kind === 'document') {
      state.activeSource = 'document'
      state.content = state.docContent
      setStatus(state.docReadOnly ? 'readonly' : state.dirty ? 'unsaved' : 'saved')
    } else if (activeTab.kind === 'note' && activeTab.notePath) {
      const buf = noteBuffers.get(activeTab.notePath)
      state.activeSource = 'vault'
      state.activeNotePath = activeTab.notePath
      state.activeNoteDoc = buf?.doc ?? null
      state.content = buf?.content ?? ''
      state.dirty = buf?.dirty ?? false
      setStatus(buf?.dirty ? 'unsaved' : 'saved')
      void orcaApi.storage.set(ACTIVE_NOTE_STORAGE_KEY, activeTab.notePath).catch(() => {})
    } else if (activeTab.kind === 'graph') {
      setStatus('idle')
    }
    renderBreadcrumb()
    renderExplorer()
    renderRightSidebar()
    updateNavAndBookmarkButtons()
  }

  function updateNavAndBookmarkButtons(): void {
    if (navBackBtn) navBackBtn.disabled = navIndex <= 0
    if (navForwardBtn) navForwardBtn.disabled = navIndex < 0 || navIndex >= navHistory.length - 1
    if (bookmarkToggleBtn) {
      const isBookmarked =
        state.activeSource === 'vault' &&
        Boolean(state.activeNotePath && bookmarks.includes(state.activeNotePath))
      bookmarkToggleBtn.classList.toggle('is-bookmarked', isBookmarked)
      bookmarkToggleBtn.disabled = !(state.activeSource === 'vault' && state.activeNotePath)
    }
  }

  function pushNavHistory(notePath: string): void {
    if (isNavTraversing) return
    if (navHistory[navIndex] === notePath) return
    navHistory.splice(navIndex + 1)
    navHistory.push(notePath)
    if (navHistory.length > 50) navHistory.shift()
    navIndex = navHistory.length - 1
    updateNavAndBookmarkButtons()
  }

  function navigateHistory(delta: -1 | 1): void {
    const nextIdx = navIndex + delta
    if (nextIdx < 0 || nextIdx >= navHistory.length) return
    navIndex = nextIdx
    isNavTraversing = true
    void openVaultNote(navHistory[navIndex], { skipFlush: false }).finally(() => {
      isNavTraversing = false
      updateNavAndBookmarkButtons()
    })
  }

  function toggleBookmark(notePath: string): void {
    if (bookmarks.includes(notePath)) {
      bookmarks = bookmarks.filter((p) => p !== notePath)
      showToast('Removed bookmark')
    } else {
      bookmarks = [notePath, ...bookmarks]
      showToast('Bookmarked note')
    }
    void orcaApi.storage.set(BOOKMARKS_STORAGE_KEY, bookmarks).catch(() => {})
    updateNavAndBookmarkButtons()
    renderExplorer()
  }

  async function openDailyNote(): Promise<void> {
    const todayPath = formatDailyNotePath(new Date(), 'Daily')
    const existing = state.snapshot?.notes.find(
      (n) => n.path.toLowerCase() === todayPath.toLowerCase()
    )
    if (existing) {
      await openVaultNote(existing.path, { focusNoteView: isPanel })
      return
    }
    const dateLabel = todayPath.replace(/^Daily\//, '').replace(/\.md$/, '')
    const template = `# ${dateLabel}\n\n## Tasks\n- [ ] \n\n## Notes\n\n`
    try {
      recordOwnWrite(todayPath)
      const created = await orcaApi.plugin.request('note.create', {
        path: todayPath,
        content: template
      })
      showToast(`Created Daily Note ${created.path}`)
      await loadSnapshot(true)
      await openVaultNote(created.path, { skipFlush: true, focusNoteView: isPanel })
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Could not open Daily Note')
    }
  }

  function disposeLocalGraph(): void {
    localGraphRO?.disconnect()
    localGraphRO = null
    localGraph?.destroy()
    localGraph = null
  }

  function extractHeadings(raw: string): Array<{ level: number; text: string; lineIndex: number }> {
    const out: Array<{ level: number; text: string; lineIndex: number }> = []
    const lines = raw.split(/\r?\n/)
    let inFence: { char: string; count: number } | null = null
    let i = 0
    if (lines[0] === '---') {
      for (let j = 1; j < lines.length; j++) {
        if (lines[j] === '---' || lines[j] === '...') {
          i = j + 1
          break
        }
      }
    }
    for (; i < lines.length; i++) {
      const trimmed = lines[i].trimStart()
      if (inFence) {
        if (new RegExp(`^${inFence.char}{${inFence.count},}\\s*$`).test(trimmed)) inFence = null
        continue
      }
      const open = trimmed.match(/^(`{3,}|~{3,})/)
      if (open) {
        inFence = { char: open[1][0], count: open[1].length }
        continue
      }
      const h = lines[i].match(/^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*$/)
      if (h) {
        out.push({ level: h[1].length, text: h[2].trim(), lineIndex: i })
      }
    }
    return out
  }

  function renderRightSidebar(): void {
    if (isPanel || !rightSidebarBody) return
    disposeLocalGraph()
    const activeTab = getActivePaneTab()
    rightSidebarBody.innerHTML = ''

    const notePath = activeTab?.kind === 'note' ? activeTab.notePath ?? null : null
    const buf = notePath ? noteBuffers.get(notePath) : undefined
    const summary = notePath ? state.snapshot?.notes.find((n) => n.path === notePath) : undefined
    const incomingPaths = buf?.doc?.backlinks ?? summary?.backlinks ?? []
    const outgoingRaw = buf?.doc?.outgoingLinks ?? summary?.outgoingLinks ?? []

    if (rightBacklinksCountEl) {
      rightBacklinksCountEl.textContent = String(incomingPaths.length)
    }

    if (!notePath) {
      rightSidebarBody.innerHTML =
        '<div class="obs-right-sidebar-empty">Open a Markdown note to view Backlinks, Outline, and Local Graph.</div>'
      return
    }

    // --- Tab 2: Outline ---
    if (state.rightSidebarTab === 'outline') {
      const headings = extractHeadings(buf?.content ?? state.content)
      const sec = document.createElement('div')
      sec.className = 'obs-right-section'
      sec.innerHTML = `<div class="obs-right-section-title"><span>Outline</span><span class="obs-backlinks-count">${headings.length}</span></div>`
      if (headings.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'obs-right-sidebar-empty'
        empty.textContent = 'No headings in this note yet. Add # Heading to build an outline.'
        sec.appendChild(empty)
      } else {
        const list = document.createElement('div')
        list.className = 'obs-right-link-list'
        for (const h of headings) {
          const item = document.createElement('button')
          item.type = 'button'
          item.className = 'obs-right-outline-item'
          item.style.paddingLeft = `${8 + (h.level - 1) * 12}px`
          item.innerHTML = `<span class="obs-outline-lvl">H${h.level}</span><span class="obs-right-link-title">${escapeHtml(h.text)}</span>`
          item.addEventListener('click', () => {
            const activePaneEl = paneWorkspaceHost.querySelector<HTMLElement>(
              `.obs-pane[data-leaf-id="${workspaceLayout.activeLeafId}"] .obs-pane-scroll`
            )
            if (activePaneEl) {
              scrollPreviewToHeading(activePaneEl, h.text)
            }
          })
          list.appendChild(item)
        }
        sec.appendChild(list)
      }
      rightSidebarBody.appendChild(sec)
      return
    }

    // --- Tab 3: Local Graph (active note + 1-hop neighbors) ---
    if (state.rightSidebarTab === 'local-graph') {
      const snapshot = state.snapshot
      if (!snapshot) return
      const localEdges = snapshot.graph.edges.filter(
        (e) => e.source === notePath || e.target === notePath
      )
      const neighborIds = new Set<string>([notePath])
      for (const e of localEdges) {
        neighborIds.add(e.source)
        neighborIds.add(e.target)
      }
      const localNodes = snapshot.graph.nodes.filter((n) => neighborIds.has(n.id))

      const wrap = document.createElement('div')
      wrap.className = 'obs-local-graph-wrap'
      const meta = document.createElement('div')
      meta.className = 'obs-right-section-title'
      meta.innerHTML = `<span>Local Graph (1-hop)</span><span class="obs-backlinks-count">${localNodes.length}</span>`

      const stageEl = document.createElement('div')
      stageEl.className = 'obs-local-graph-stage'
      const canvas = document.createElement('canvas')
      canvas.className = 'obs-graph-canvas'
      stageEl.appendChild(canvas)

      wrap.append(meta, stageEl)
      rightSidebarBody.appendChild(wrap)

      localGraph = new ObsidianGraph(canvas, {
        onSelectNode: (nodeId, unresolved) => {
          handleGraphNodeSelect(nodeId, unresolved)
        },
        onHoverNode: () => {}
      })
      localGraph.setData(localNodes, localEdges, notePath)
      localGraphRO = new ResizeObserver(() => localGraph?.resize())
      localGraphRO.observe(stageEl)
      window.requestAnimationFrame(() => localGraph?.resize())
      return
    }

    // --- Tab 1: Backlinks & Outgoing links ---
    const incomingSection = document.createElement('div')
    incomingSection.className = 'obs-right-section'
    incomingSection.innerHTML = `<div class="obs-right-section-title"><span>Linked mentions</span><span class="obs-backlinks-count">${incomingPaths.length}</span></div>`

    if (incomingPaths.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'obs-right-sidebar-empty'
      empty.textContent = 'No linked mentions yet.'
      incomingSection.appendChild(empty)
    } else {
      const list = document.createElement('div')
      list.className = 'obs-right-link-list'
      for (const p of incomingPaths) {
        const note = state.snapshot?.notes.find((n) => n.path === p)
        const title = note?.title ?? splitPath(p).title
        const folder = note?.folder ?? splitPath(p).folder
        const item = document.createElement('button')
        item.type = 'button'
        item.className = 'obs-right-link-item'
        item.title = p
        item.innerHTML = `${ICONS.file}<span class="obs-right-link-meta"><span class="obs-right-link-title">${escapeHtml(title)}</span>${folder ? `<span class="obs-right-link-folder">${escapeHtml(folder)}</span>` : ''}</span>`
        item.addEventListener('click', () => {
          void openVaultNote(p)
        })
        list.appendChild(item)
      }
      incomingSection.appendChild(list)
    }

    const outgoingSection = document.createElement('div')
    outgoingSection.className = 'obs-right-section'
    outgoingSection.innerHTML = `<div class="obs-right-section-title"><span>Outgoing links</span><span class="obs-backlinks-count">${outgoingRaw.length}</span></div>`

    if (outgoingRaw.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'obs-right-sidebar-empty'
      empty.textContent = 'No outgoing wikilinks.'
      outgoingSection.appendChild(empty)
    } else {
      const list = document.createElement('div')
      list.className = 'obs-right-link-list'
      for (const target of outgoingRaw) {
        const note = state.snapshot?.notes.find((n) => n.path === target)
        const title = note?.title ?? target.replace(/\.md$/i, '')
        const item = document.createElement('button')
        item.type = 'button'
        item.className = 'obs-right-link-item'
        item.title = target
        item.innerHTML = `${ICONS.link}<span class="obs-right-link-meta"><span class="obs-right-link-title">${escapeHtml(title)}</span></span>`
        item.addEventListener('click', () => {
          handleWikilinkNavigation(target)
        })
        list.appendChild(item)
      }
      outgoingSection.appendChild(list)
    }

    rightSidebarBody.append(incomingSection, outgoingSection)

    // --- Unlinked mentions (async search for active note title) ---
    const searchTerm = (buf?.doc?.title ?? summary?.title ?? splitPath(notePath).title).trim()
    if (searchTerm.length >= 2) {
      const unlinkedSection = document.createElement('div')
      unlinkedSection.className = 'obs-right-section'
      unlinkedSection.innerHTML = `<div class="obs-right-section-title"><span>Unlinked mentions</span><span class="obs-backlinks-count">…</span></div>`
      rightSidebarBody.appendChild(unlinkedSection)

      const linkedSet = new Set<string>([notePath, ...incomingPaths])
      const targetNoExt = notePath.replace(/\.md$/i, '')

      void orcaApi.plugin
        .request('note.search', { query: searchTerm })
        .then(({ hits }) => {
          if (!unlinkedSection.isConnected) return
          const unlinked = hits.filter((h) => !linkedSet.has(h.path) && h.matchType === 'content')
          const badge = unlinkedSection.querySelector('.obs-backlinks-count')
          if (badge) badge.textContent = String(unlinked.length)

          if (unlinked.length === 0) {
            const empty = document.createElement('div')
            empty.className = 'obs-right-sidebar-empty'
            empty.textContent = 'No unlinked mentions.'
            unlinkedSection.appendChild(empty)
            return
          }

          const list = document.createElement('div')
          list.className = 'obs-right-link-list'
          for (const hit of unlinked.slice(0, 8)) {
            const row = document.createElement('div')
            row.className = 'obs-unlinked-row'
            const openBtn = document.createElement('button')
            openBtn.type = 'button'
            openBtn.className = 'obs-right-link-item'
            openBtn.innerHTML = `${ICONS.file}<span class="obs-right-link-meta"><span class="obs-right-link-title">${escapeHtml(hit.title)}</span><span class="obs-right-link-folder">${escapeHtml(hit.snippet || hit.folder || '/')}</span></span>`
            openBtn.addEventListener('click', () => void openVaultNote(hit.path))

            const linkBtn = document.createElement('button')
            linkBtn.type = 'button'
            linkBtn.className = 'obs-btn obs-btn-ghost obs-unlinked-btn'
            linkBtn.textContent = 'Link'
            linkBtn.title = `Convert mention to [[${targetNoExt}]]`
            linkBtn.addEventListener('click', async () => {
              linkBtn.disabled = true
              try {
                const doc = await orcaApi.plugin.request('note.read', { path: hit.path })
                const linked = linkUnlinkedMention(doc.content, searchTerm, targetNoExt)
                if (linked.changed) {
                  recordOwnWrite(hit.path)
                  await orcaApi.plugin.request('note.write', {
                    path: hit.path,
                    content: linked.content
                  })
                  const openBuf = noteBuffers.get(hit.path)
                  if (openBuf && !openBuf.dirty) {
                    openBuf.content = linked.content
                    paneWorkspace?.syncTabContent({ kind: 'note', notePath: hit.path })
                  }
                  showToast(`Linked mention in ${hit.title}`)
                  await loadSnapshot(true)
                  renderRightSidebar()
                }
              } catch {
                linkBtn.disabled = false
              }
            })

            row.append(openBtn, linkBtn)
            list.appendChild(row)
          }
          unlinkedSection.appendChild(list)
        })
        .catch(() => {})
    }
  }

  function renderEditorWorkspace(): void {
    if (isPanel || !paneWorkspace) return
    renderViewChrome()
    const vaultMissing = state.snapshot !== null && !state.snapshot.exists
    const hasAnyTabs = listLeaves(workspaceLayout.root).some((l) => l.tabs.length > 0)
    if (!vaultMissing && (hasAnyTabs || state.hasWorkspaceDoc)) {
      paneWorkspace.render(workspaceLayout)
    }
  }

  function handleDropOnPane(payload: DragPayload, targetLeafId: string, zone: DropZone): void {
    if (payload.kind === 'tab') {
      workspaceLayout = moveOrSplitTab(
        workspaceLayout,
        { leafId: payload.leafId, tabId: payload.tabId },
        targetLeafId,
        zone
      )
      syncStateFromActivePane()
      renderEditorWorkspace()
      return
    }
    if (payload.kind === 'document') {
      workspaceLayout = moveOrSplitTab(
        workspaceLayout,
        { newTab: { kind: 'document', title: payload.title, viewMode: 'edit' } },
        targetLeafId,
        zone
      )
      syncStateFromActivePane()
      renderEditorWorkspace()
      return
    }
    if (payload.kind === 'base') {
      workspaceLayout = moveOrSplitTab(
        workspaceLayout,
        {
          newTab: {
            kind: 'base',
            notePath: payload.basePath,
            title: payload.title,
            viewMode: 'preview'
          }
        },
        targetLeafId,
        zone
      )
      syncStateFromActivePane()
      renderEditorWorkspace()
      void loadBaseBuffer(payload.basePath)
      return
    }
    if (payload.kind === 'note') {
      workspaceLayout = moveOrSplitTab(
        workspaceLayout,
        {
          newTab: {
            kind: 'note',
            notePath: payload.notePath,
            title: payload.title,
            viewMode: 'edit'
          }
        },
        targetLeafId,
        zone
      )
      syncStateFromActivePane()
      renderEditorWorkspace()
      void loadNoteBuffer(payload.notePath)
    }
  }

  function handleWikilinkNavigation(rawTarget: string, explicitHeading?: string): void {
    const currentFolder =
      state.activeSource === 'vault' && state.activeNotePath
        ? splitPath(state.activeNotePath).folder
        : ''
    const resolved = resolveWikilinkTarget(rawTarget, state.snapshot?.notes ?? [], currentFolder)
    const targetHeading = explicitHeading ?? resolved.heading

    if (!resolved.resolvedPath && targetHeading && !resolved.suggestedPath) {
      scrollPreviewToHeading(previewPane, targetHeading)
      return
    }

    if (resolved.resolvedPath) {
      void openVaultNote(resolved.resolvedPath, { heading: targetHeading })
    } else if (resolved.suggestedPath) {
      state.banner = {
        kind: 'create-link',
        targetPath: resolved.suggestedPath,
        displayLabel: resolved.displayLabel || resolved.suggestedPath
      }
      renderBanner()
    }
  }

  function renderViewChrome(): void {
    const activeView = getActiveView()
    for (const [key, btn] of viewSwitchButtons.entries()) {
      btn.classList.toggle('is-active', key === activeView)
    }

    shell.classList.toggle('is-narrow-viewport', !isPanel && responsiveSidebars.isNarrow)
    shell.classList.toggle('is-sidebar-collapsed', !isPanel && state.sidebarCollapsed)
    shell.classList.toggle('is-right-sidebar-collapsed', !isPanel && state.rightSidebarCollapsed)
    rightSidebarToggleBtn?.classList.toggle('is-active', !state.rightSidebarCollapsed)

    const vaultMissing = state.snapshot !== null && !state.snapshot.exists

    if (!isPanel) {
      const hasAnyTabs = listLeaves(workspaceLayout.root).some((l) => l.tabs.length > 0)
      const showMissing = vaultMissing && state.activeSource !== 'document' && !hasAnyTabs
      const showNoNotes =
        !showMissing &&
        !hasAnyTabs &&
        !state.hasWorkspaceDoc &&
        state.snapshot !== null &&
        state.snapshot.notes.length === 0

      emptyState.classList.toggle('obs-hidden', !(showMissing || showNoNotes))
      panelExplorerWrap.classList.add('obs-hidden')
      graphStage.classList.add('obs-hidden')
      noteWorkspace.classList.add('obs-hidden')
      paneWorkspaceHost.classList.toggle('obs-hidden', showMissing || showNoNotes)

      if (showMissing) {
        renderEmptyState('missing-vault')
      } else if (showNoNotes) {
        renderEmptyState('no-notes')
      }
      return
    }

    const noActiveContent =
      state.activeSource === 'vault' && !state.activeNotePath && !state.hasWorkspaceDoc

    // Decide which stage surface is visible (Panel mode)
    const showMissing = vaultMissing && state.activeSource !== 'document'
    const showPanelExplorer = isPanel && activeView === 'notes' && !showMissing
    const showGraph = activeView === 'graph' && !showMissing
    const showNoteEmpty = !showMissing && !showPanelExplorer && !showGraph && noActiveContent
    const showNoteWorkspace = !showMissing && !showPanelExplorer && !showGraph && !showNoteEmpty

    emptyState.classList.toggle('obs-hidden', !(showMissing || showNoteEmpty))
    panelExplorerWrap.classList.toggle('obs-hidden', !showPanelExplorer)
    graphStage.classList.toggle('obs-hidden', !showGraph)
    noteWorkspace.classList.toggle('obs-hidden', !showNoteWorkspace)
    paneWorkspaceHost.classList.add('obs-hidden')

    if (showMissing) {
      renderEmptyState('missing-vault')
    } else if (showNoteEmpty) {
      renderEmptyState('no-notes')
    }

    if (showNoteWorkspace) {
      panelNoteBar.classList.toggle('obs-hidden', !isPanel)
      const isEdit = activeView === 'edit'
      const isPreview = activeView === 'preview'

      panes.classList.remove('layout-split')
      panes.classList.toggle('layout-preview', isPreview)
      editorPane.classList.toggle('obs-hidden', isPreview)
      previewPane.classList.toggle('obs-hidden', isEdit)
      if (isEdit && panelLiveEditor) {
        panelLiveEditor.setContent(state.content, {
          preserveActiveBlock: true,
          existingPaths: buildExistingPathSet(state.snapshot),
          readOnly: state.activeSource === 'document' && state.docReadOnly
        })
      }
    }

    if (showGraph) {
      ensureGraphMounted()
      renderGraphHud()
      window.requestAnimationFrame(() => {
        graph?.resize()
      })
    }
  }

  function renderEmptyState(kind: 'missing-vault' | 'no-notes'): void {
    if (kind === 'missing-vault') {
      const configuredPath = state.snapshot?.vaultPath || '(not configured)'
      emptyState.innerHTML = `
        <div class="obs-empty-icon">${ICONS.folder}</div>
        <h3 class="obs-empty-title">Obsidian Vault Not Found</h3>
        <p class="obs-empty-desc">
          Could not access vault at <code>${escapeHtml(configuredPath)}</code>.
          Update the <strong>Obsidian Vault Path</strong> setting in Orca Plugin Settings, then retry.
        </p>
      `
      const retryBtn = document.createElement('button')
      retryBtn.type = 'button'
      retryBtn.className = 'obs-btn obs-btn-accent'
      retryBtn.innerHTML = `${ICONS.refresh}<span>Retry Vault Connection</span>`
      retryBtn.addEventListener('click', () => {
        void loadSnapshot(true)
      })
      emptyState.appendChild(retryBtn)
      return
    }

    emptyState.innerHTML = `
      <div class="obs-empty-icon">${ICONS.gem}</div>
      <h3 class="obs-empty-title">${state.loading ? 'Loading Obsidian Vault…' : 'No Notes Yet'}</h3>
      <p class="obs-empty-desc">
        ${
          state.loading
            ? 'Indexing notes, tags, and backlinks from your local vault.'
            : 'Create your first Markdown note to start writing and building your knowledge graph.'
        }
      </p>
    `
    if (!state.loading) {
      const createBtn = document.createElement('button')
      createBtn.type = 'button'
      createBtn.className = 'obs-btn obs-btn-accent'
      createBtn.innerHTML = `${ICONS.plus}<span>Create First Note</span>`
      createBtn.addEventListener('click', () => openNewNoteBanner())
      emptyState.appendChild(createBtn)
    }
  }

  function renderBanner(): void {
    bannerSlot.innerHTML = ''
    const banner = state.banner
    if (!banner) return

    const bar = document.createElement('div')
    bar.className = 'obs-inline-bar'

    if (banner.kind === 'find-replace') {
      bar.classList.add('is-accent', 'obs-find-bar')
      const findInput = document.createElement('input')
      findInput.type = 'text'
      findInput.className = 'obs-inline-input'
      findInput.value = banner.query ?? ''
      findInput.placeholder = 'Find in note…'

      const replaceInput = document.createElement('input')
      replaceInput.type = 'text'
      replaceInput.className = 'obs-inline-input'
      replaceInput.placeholder = 'Replace with…'

      const countEl = document.createElement('span')
      countEl.className = 'obs-find-count'

      const getActiveText = (): string => {
        if (!isPanel) {
          const tab = getActivePaneTab()
          if (tab?.kind === 'note' && tab.notePath) {
            return noteBuffers.get(tab.notePath)?.content ?? ''
          }
          if (tab?.kind === 'document') return state.docContent
          return ''
        }
        return state.content
      }

      const applyReplacedText = (nextText: string) => {
        if (!isPanel) {
          const tab = getActivePaneTab()
          if (tab?.kind === 'note' && tab.notePath) {
            const buf = ensureNoteBuffer(tab.notePath)
            buf.content = nextText
            buf.dirty = true
            state.content = nextText
            state.dirty = true
            setStatus('unsaved')
            scheduleBufferAutoSave(tab.notePath)
            paneWorkspace?.syncTabContent({ kind: 'note', notePath: tab.notePath })
            paneWorkspace?.syncDirtyIndicators()
          }
        } else {
          panelLiveEditor?.setContent(nextText, { preserveActiveBlock: false })
          handleContentEdit(nextText, true)
        }
      }

      const updateCount = () => {
        const n = countTextMatches(getActiveText(), findInput.value)
        countEl.textContent = findInput.value ? `${n} match${n === 1 ? '' : 'es'}` : ''
      }

      const replaceOneBtn = document.createElement('button')
      replaceOneBtn.type = 'button'
      replaceOneBtn.className = 'obs-btn'
      replaceOneBtn.textContent = 'Replace'
      replaceOneBtn.addEventListener('click', () => {
        const res = replaceTextMatches(getActiveText(), findInput.value, replaceInput.value, false)
        if (res.replaced > 0) {
          applyReplacedText(res.content)
          updateCount()
        }
      })

      const replaceAllBtn = document.createElement('button')
      replaceAllBtn.type = 'button'
      replaceAllBtn.className = 'obs-btn obs-btn-accent'
      replaceAllBtn.textContent = 'All'
      replaceAllBtn.addEventListener('click', () => {
        const res = replaceTextMatches(getActiveText(), findInput.value, replaceInput.value, true)
        if (res.replaced > 0) {
          applyReplacedText(res.content)
          showToast(`Replaced ${res.replaced} occurrence${res.replaced === 1 ? '' : 's'}`)
          updateCount()
        }
      })

      const closeBtn = document.createElement('button')
      closeBtn.type = 'button'
      closeBtn.className = 'obs-btn obs-btn-ghost obs-btn-icon'
      closeBtn.innerHTML = ICONS.x
      closeBtn.addEventListener('click', () => {
        state.banner = null
        renderBanner()
      })

      findInput.addEventListener('input', updateCount)
      const onEsc = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          state.banner = null
          renderBanner()
        }
      }
      findInput.addEventListener('keydown', onEsc)
      replaceInput.addEventListener('keydown', onEsc)

      const actions = document.createElement('div')
      actions.className = 'obs-inline-actions'
      actions.append(countEl, replaceOneBtn, replaceAllBtn, closeBtn)
      bar.append(findInput, replaceInput, actions)
      bannerSlot.appendChild(bar)
      updateCount()
      window.requestAnimationFrame(() => findInput.focus())
      return
    }

    if (banner.kind === 'rename-note') {
      bar.classList.add('is-accent')
      const input = document.createElement('input')
      input.type = 'text'
      input.className = 'obs-inline-input'
      input.value = banner.path
      input.setAttribute('aria-label', 'Rename or move note path')

      const actions = document.createElement('div')
      actions.className = 'obs-inline-actions'
      const renameBtn = document.createElement('button')
      renameBtn.type = 'button'
      renameBtn.className = 'obs-btn obs-btn-accent'
      renameBtn.textContent = 'Rename & Update Links'
      const cancelBtn = document.createElement('button')
      cancelBtn.type = 'button'
      cancelBtn.className = 'obs-btn'
      cancelBtn.textContent = 'Cancel'

      const submit = async () => {
        const normalized = normalizeNotePath(input.value)
        if (!normalized || normalized === banner.path) {
          state.banner = null
          renderBanner()
          return
        }
        renameBtn.disabled = true
        await renameNoteAt(banner.path, normalized)
      }
      renameBtn.addEventListener('click', () => void submit())
      cancelBtn.addEventListener('click', () => {
        state.banner = null
        renderBanner()
      })
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          void submit()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          state.banner = null
          renderBanner()
        }
      })

      actions.append(cancelBtn, renameBtn)
      bar.append(input, actions)
      bannerSlot.appendChild(bar)
      window.requestAnimationFrame(() => {
        input.focus()
        const slashIdx = input.value.lastIndexOf('/')
        const dotIdx = input.value.toLowerCase().endsWith('.md')
          ? input.value.length - 3
          : input.value.length
        input.setSelectionRange(slashIdx + 1, dotIdx)
      })
      return
    }

    if (banner.kind === 'new-folder') {
      bar.classList.add('is-accent')
      const input = document.createElement('input')
      input.type = 'text'
      input.className = 'obs-inline-input'
      input.value = banner.parentFolder ? `${banner.parentFolder}/New Folder` : 'New Folder'
      input.placeholder = 'e.g. Projects/Notes'
      input.setAttribute('aria-label', 'New folder path')

      const actions = document.createElement('div')
      actions.className = 'obs-inline-actions'
      const createBtn = document.createElement('button')
      createBtn.type = 'button'
      createBtn.className = 'obs-btn obs-btn-accent'
      createBtn.textContent = 'Create Folder'
      const cancelBtn = document.createElement('button')
      cancelBtn.type = 'button'
      cancelBtn.className = 'obs-btn'
      cancelBtn.textContent = 'Cancel'

      const submit = async () => {
        const clean = input.value.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
        if (!clean) {
          input.focus()
          return
        }
        createBtn.disabled = true
        await createFolderAt(clean)
      }
      createBtn.addEventListener('click', () => void submit())
      cancelBtn.addEventListener('click', () => {
        state.banner = null
        renderBanner()
      })
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          void submit()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          state.banner = null
          renderBanner()
        }
      })

      actions.append(cancelBtn, createBtn)
      bar.append(input, actions)
      bannerSlot.appendChild(bar)
      window.requestAnimationFrame(() => {
        input.focus()
        const slashIdx = input.value.lastIndexOf('/')
        input.setSelectionRange(slashIdx + 1, input.value.length)
      })
      return
    }

    if (banner.kind === 'rename-folder') {
      bar.classList.add('is-accent')
      const input = document.createElement('input')
      input.type = 'text'
      input.className = 'obs-inline-input'
      input.value = banner.path
      input.setAttribute('aria-label', 'Rename folder path')

      const actions = document.createElement('div')
      actions.className = 'obs-inline-actions'
      const renameBtn = document.createElement('button')
      renameBtn.type = 'button'
      renameBtn.className = 'obs-btn obs-btn-accent'
      renameBtn.textContent = 'Rename'
      const cancelBtn = document.createElement('button')
      cancelBtn.type = 'button'
      cancelBtn.className = 'obs-btn'
      cancelBtn.textContent = 'Cancel'

      const submit = async () => {
        const clean = input.value.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
        if (!clean || clean === banner.path) {
          state.banner = null
          renderBanner()
          return
        }
        renameBtn.disabled = true
        await renameFolderAt(banner.path, clean)
      }
      renameBtn.addEventListener('click', () => void submit())
      cancelBtn.addEventListener('click', () => {
        state.banner = null
        renderBanner()
      })
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          void submit()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          state.banner = null
          renderBanner()
        }
      })

      actions.append(cancelBtn, renameBtn)
      bar.append(input, actions)
      bannerSlot.appendChild(bar)
      window.requestAnimationFrame(() => {
        input.focus()
        const slashIdx = input.value.lastIndexOf('/')
        input.setSelectionRange(slashIdx + 1, input.value.length)
      })
      return
    }

    if (banner.kind === 'delete-folder') {
      bar.classList.add('is-danger')
      const text = document.createElement('span')
      text.className = 'obs-inline-text'
      text.innerHTML = `Delete folder <strong>${escapeHtml(banner.path)}</strong> and all notes inside?`
      const actions = document.createElement('div')
      actions.className = 'obs-inline-actions'
      const confirmBtn = document.createElement('button')
      confirmBtn.type = 'button'
      confirmBtn.className = 'obs-btn obs-btn-danger'
      confirmBtn.textContent = 'Delete'
      const cancelBtn = document.createElement('button')
      cancelBtn.type = 'button'
      cancelBtn.className = 'obs-btn'
      cancelBtn.textContent = 'Cancel'
      confirmBtn.addEventListener('click', () => {
        confirmBtn.disabled = true
        void deleteFolderAt(banner.path)
      })
      cancelBtn.addEventListener('click', () => {
        state.banner = null
        renderBanner()
      })
      actions.append(cancelBtn, confirmBtn)
      bar.append(text, actions)
      bannerSlot.appendChild(bar)
      return
    }

    if (banner.kind === 'new-note') {
      bar.classList.add('is-accent')
      const input = document.createElement('input')
      input.type = 'text'
      input.className = 'obs-inline-input'
      input.value = banner.initialPath
      input.placeholder = 'e.g. Inbox/New Idea.md'
      input.setAttribute('aria-label', 'New note path')

      const actions = document.createElement('div')
      actions.className = 'obs-inline-actions'

      const createBtn = document.createElement('button')
      createBtn.type = 'button'
      createBtn.className = 'obs-btn obs-btn-accent'
      createBtn.textContent = 'Create'

      const cancelBtn = document.createElement('button')
      cancelBtn.type = 'button'
      cancelBtn.className = 'obs-btn'
      cancelBtn.textContent = 'Cancel'

      const submit = async () => {
        const normalized = normalizeNotePath(input.value)
        if (!normalized) {
          input.focus()
          return
        }
        createBtn.disabled = true
        await createAndOpenNote(normalized)
      }

      createBtn.addEventListener('click', () => void submit())
      cancelBtn.addEventListener('click', () => {
        state.banner = null
        renderBanner()
      })
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          void submit()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          state.banner = null
          renderBanner()
        }
      })

      actions.append(createBtn, cancelBtn)
      bar.append(input, actions)
      bannerSlot.appendChild(bar)
      window.requestAnimationFrame(() => {
        input.focus()
        const slashIdx = input.value.lastIndexOf('/')
        const dotIdx = input.value.toLowerCase().lastIndexOf('.md')
        input.setSelectionRange(slashIdx + 1, dotIdx > slashIdx ? dotIdx : input.value.length)
      })
      return
    }

    if (banner.kind === 'create-link') {
      bar.classList.add('is-accent')
      const text = document.createElement('div')
      text.className = 'obs-inline-bar-text'
      text.innerHTML = `Note <code>${escapeHtml(banner.displayLabel)}</code> doesn't exist yet. Create <code>${escapeHtml(banner.targetPath)}</code>?`

      const actions = document.createElement('div')
      actions.className = 'obs-inline-actions'
      const createBtn = document.createElement('button')
      createBtn.type = 'button'
      createBtn.className = 'obs-btn obs-btn-accent'
      createBtn.textContent = 'Create Note'
      createBtn.addEventListener('click', () => {
        createBtn.disabled = true
        void createAndOpenNote(banner.targetPath)
      })

      const cancelBtn = document.createElement('button')
      cancelBtn.type = 'button'
      cancelBtn.className = 'obs-btn'
      cancelBtn.textContent = 'Cancel'
      cancelBtn.addEventListener('click', () => {
        state.banner = null
        renderBanner()
      })

      actions.append(createBtn, cancelBtn)
      bar.append(text, actions)
      bannerSlot.appendChild(bar)
      return
    }

    if (banner.kind === 'delete-note') {
      bar.classList.add('is-danger')
      const text = document.createElement('div')
      text.className = 'obs-inline-bar-text'
      text.innerHTML = `Delete <code>${escapeHtml(banner.path)}</code> permanently from vault?`

      const actions = document.createElement('div')
      actions.className = 'obs-inline-actions'
      const confirmBtn = document.createElement('button')
      confirmBtn.type = 'button'
      confirmBtn.className = 'obs-btn obs-btn-danger'
      confirmBtn.textContent = 'Delete'
      confirmBtn.addEventListener('click', () => {
        confirmBtn.disabled = true
        void deleteNote(banner.path)
      })

      const cancelBtn = document.createElement('button')
      cancelBtn.type = 'button'
      cancelBtn.className = 'obs-btn'
      cancelBtn.textContent = 'Cancel'
      cancelBtn.addEventListener('click', () => {
        state.banner = null
        renderBanner()
      })

      actions.append(confirmBtn, cancelBtn)
      bar.append(text, actions)
      bannerSlot.appendChild(bar)
      return
    }

    if (banner.kind === 'external-conflict') {
      bar.classList.add('is-warning')
      const text = document.createElement('div')
      text.className = 'obs-inline-bar-text'
      text.innerHTML = `<code>${escapeHtml(banner.path)}</code> changed externally (MCP/disk) while you have unsaved edits.`

      const actions = document.createElement('div')
      actions.className = 'obs-inline-actions'
      const reloadBtn = document.createElement('button')
      reloadBtn.type = 'button'
      reloadBtn.className = 'obs-btn obs-btn-accent'
      reloadBtn.textContent = 'Reload from disk'
      reloadBtn.addEventListener('click', () => {
        state.banner = null
        state.dirty = false
        renderBanner()
        void openVaultNote(banner.path, { skipFlush: true, showSynced: true })
      })

      const keepBtn = document.createElement('button')
      keepBtn.type = 'button'
      keepBtn.className = 'obs-btn'
      keepBtn.textContent = 'Keep mine'
      keepBtn.addEventListener('click', () => {
        state.banner = null
        renderBanner()
      })

      actions.append(reloadBtn, keepBtn)
      bar.append(text, actions)
      bannerSlot.appendChild(bar)
      return
    }

    if (banner.kind === 'deleted-externally') {
      bar.classList.add('is-warning')
      const text = document.createElement('div')
      text.className = 'obs-inline-bar-text'
      text.innerHTML = `<code>${escapeHtml(banner.path)}</code> was removed on disk. Save to recreate it, or dismiss.`

      const actions = document.createElement('div')
      actions.className = 'obs-inline-actions'
      const recreateBtn = document.createElement('button')
      recreateBtn.type = 'button'
      recreateBtn.className = 'obs-btn obs-btn-accent'
      recreateBtn.textContent = 'Save & Recreate'
      recreateBtn.addEventListener('click', () => {
        state.banner = null
        renderBanner()
        void saveCurrentNote()
      })

      const dismissBtn = document.createElement('button')
      dismissBtn.type = 'button'
      dismissBtn.className = 'obs-btn'
      dismissBtn.textContent = 'Dismiss'
      dismissBtn.addEventListener('click', () => {
        state.banner = null
        renderBanner()
      })

      actions.append(recreateBtn, dismissBtn)
      bar.append(text, actions)
      bannerSlot.appendChild(bar)
    }
  }

  function renderTags(): void {
    const tags = state.snapshot?.tags ?? []
    tagStrip.innerHTML = ''
    if (!tags.length) {
      tagStrip.classList.add('obs-hidden')
      return
    }

    tagStrip.classList.remove('obs-hidden')
    for (const item of tags.slice(0, 40)) {
      const normalized = item.tag.replace(/^#/, '')
      const chip = document.createElement('button')
      chip.type = 'button'
      chip.className = `obs-tag-chip${state.activeTag === normalized ? ' is-active' : ''}`
      chip.innerHTML = `<span>#${escapeHtml(normalized)}</span><span class="obs-tag-count">${item.count}</span>`
      chip.addEventListener('click', () => {
        toggleTagFilter(normalized)
      })
      tagStrip.appendChild(chip)
    }
  }

  function renderExplorer(): void {
    searchClearBtn.classList.toggle('obs-hidden', !state.searchQuery)
    workspaceDocBtn.classList.toggle('obs-hidden', !state.hasWorkspaceDoc || isPanel)
    workspaceDocBtn.classList.toggle('is-active', state.activeSource === 'document')

    renderTags()

    const snapshot = state.snapshot
    if (!snapshot) {
      treeScroll.innerHTML = '<div class="obs-empty-desc" style="padding: 12px">Loading vault…</div>'
      explorerMeta.textContent = 'Connecting…'
      vaultPathLabel.textContent = ''
      return
    }

    const noteCount = snapshot.notes.length
    const edgeCount = snapshot.graph.edges.length
    explorerMeta.innerHTML = `<span>${noteCount} ${noteCount === 1 ? 'note' : 'notes'}</span><span>${edgeCount} ${edgeCount === 1 ? 'link' : 'links'}</span>`
    vaultPathLabel.textContent = snapshot.vaultPath
    vaultPathLabel.title = snapshot.vaultPath

    treeScroll.innerHTML = ''

    const filtering = Boolean(state.searchQuery.trim() || state.activeTag)
    if (filtering) {
      const hits = state.searchHits ?? computeLocalSearchHits(snapshot.notes, state.searchQuery, state.activeTag)
      if (!hits.length) {
        treeScroll.innerHTML = '<div class="obs-empty-desc" style="padding: 14px 8px">No matching notes found.</div>'
        return
      }
      for (const hit of hits) {
        const row = document.createElement('button')
        row.type = 'button'
        row.className = `obs-search-hit${state.activeSource === 'vault' && state.activeNotePath === hit.path ? ' is-active' : ''}`
        row.innerHTML = `
          <div class="obs-search-hit-head">
            <span class="obs-search-hit-title">${escapeHtml(hit.title)}</span>
            ${hit.folder ? `<span class="obs-search-hit-folder">${escapeHtml(hit.folder)}</span>` : ''}
          </div>
          ${hit.snippet ? `<div class="obs-search-hit-snippet">${escapeHtml(hit.snippet)}</div>` : ''}
        `
        row.addEventListener('click', () => {
          void openVaultNote(hit.path, { focusNoteView: isPanel })
        })
        if (!isPanel) {
          row.draggable = true
          row.addEventListener('dragstart', (ev) => {
            const payload: DragPayload = { kind: 'note', notePath: hit.path, title: hit.title }
            setExternalDragPayload(payload)
            if (ev.dataTransfer) {
              ev.dataTransfer.effectAllowed = 'copyMove'
              ev.dataTransfer.setData('text/plain', JSON.stringify(payload))
            }
          })
          row.addEventListener('dragend', () => setExternalDragPayload(null))
        }
        treeScroll.appendChild(row)
      }
      return
    }

    if (!snapshot.tree.length) {
      treeScroll.innerHTML = '<div class="obs-empty-desc" style="padding: 14px 8px">Vault is empty. Click + New to add a note.</div>'
      return
    }

    const frag = document.createDocumentFragment()

    // Bookmarks section at top of file tree
    const validBookmarks = bookmarks.filter((p) => snapshot.notes.some((n) => n.path === p))
    if (validBookmarks.length > 0) {
      const bmHeader = document.createElement('div')
      bmHeader.className = 'obs-tree-section-label'
      bmHeader.innerHTML = `${ICONS.star}<span>Bookmarks</span>`
      frag.appendChild(bmHeader)
      for (const bmPath of validBookmarks) {
        const note = snapshot.notes.find((n) => n.path === bmPath)!
        const isActive = state.activeSource === 'vault' && state.activeNotePath === bmPath
        const row = document.createElement('button')
        row.type = 'button'
        row.className = `obs-tree-note-row obs-tree-bookmark-row${isActive ? ' is-active' : ''}`
        row.style.paddingLeft = '12px'
        row.title = bmPath
        row.innerHTML = `${ICONS.star}<span class="obs-tree-label">${escapeHtml(note.title)}</span>`
        row.addEventListener('click', () => void openVaultNote(bmPath, { focusNoteView: isPanel }))
        row.addEventListener('contextmenu', (ev) => {
          ev.preventDefault()
          openNoteMenu(bmPath, ev.clientX, ev.clientY)
        })
        frag.appendChild(row)
      }
      const divider = document.createElement('div')
      divider.className = 'obs-tree-divider'
      frag.appendChild(divider)
    }

    appendTreeNodes(frag, snapshot.tree, 0)
    treeScroll.appendChild(frag)
  }

  function collectAllFolderPaths(nodes: VaultTreeNode[]): string[] {
    const out: string[] = []
    for (const n of nodes) {
      if (n.kind === 'folder') {
        out.push(n.path)
        if (n.children?.length) out.push(...collectAllFolderPaths(n.children))
      }
    }
    return out
  }

  let activeFolderMenu: HTMLElement | null = null
  function closeFolderMenu(): void {
    if (activeFolderMenu) {
      activeFolderMenu.remove()
      activeFolderMenu = null
    }
  }

  function openFolderMenu(folderPath: string, x: number, y: number): void {
    closeFolderMenu()
    const menu = document.createElement('div')
    menu.className = 'obs-context-menu'

    const addItem = (label: string, iconHtml: string, onClick: () => void, danger = false) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = `obs-context-menu-item${danger ? ' is-danger' : ''}`
      btn.innerHTML = `${iconHtml}<span>${escapeHtml(label)}</span>`
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation()
        closeFolderMenu()
        onClick()
      })
      menu.appendChild(btn)
    }

    addItem('New Note', ICONS.plus, () => {
      state.selectedFolder = folderPath
      if (isPanel) {
        state.banner = { kind: 'new-note', initialPath: `${folderPath}/Untitled.md` }
        renderBanner()
      } else {
        void createBlankNoteInLeaf(workspaceLayout.activeLeafId, folderPath)
      }
    })
    addItem('New Subfolder', ICONS.folderPlus, () => {
      state.selectedFolder = folderPath
      state.collapsedFolders.delete(folderPath)
      state.banner = { kind: 'new-folder', parentFolder: folderPath }
      renderBanner()
    })
    addItem('Rename Folder', ICONS.edit, () => {
      state.banner = { kind: 'rename-folder', path: folderPath }
      renderBanner()
    })
    addItem(
      'Delete Folder',
      ICONS.trash,
      () => {
        state.banner = { kind: 'delete-folder', path: folderPath }
        renderBanner()
      },
      true
    )

    document.body.appendChild(menu)
    const rect = menu.getBoundingClientRect()
    const clampedX = Math.min(x, Math.max(8, window.innerWidth - rect.width - 8))
    const clampedY = Math.min(y, Math.max(8, window.innerHeight - rect.height - 8))
    menu.style.left = `${clampedX}px`
    menu.style.top = `${clampedY}px`
    activeFolderMenu = menu

    const onOutside = (ev: MouseEvent) => {
      if (!menu.contains(ev.target as Node)) {
        closeFolderMenu()
        window.removeEventListener('mousedown', onOutside)
      }
    }
    window.setTimeout(() => window.addEventListener('mousedown', onOutside), 0)
  }

  function appendTreeNodes(parent: DocumentFragment, nodes: VaultTreeNode[], depth: number): void {
    const sorted = [...nodes].sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    })

    for (const node of sorted) {
      const padLeft = 8 + depth * 14
      if (node.kind === 'folder') {
        const collapsed = state.collapsedFolders.has(node.path)
        const isSelectedFolder = state.selectedFolder === node.path
        const item = document.createElement('div')
        item.className = `obs-tree-folder-item${isSelectedFolder ? ' is-selected' : ''}`

        const row = document.createElement('button')
        row.type = 'button'
        row.className = `obs-tree-folder-row${isSelectedFolder ? ' is-selected' : ''}`
        row.style.paddingLeft = `${padLeft}px`
        row.innerHTML = `${collapsed ? ICONS.chevronRight : ICONS.chevronDown}${ICONS.folder}<span class="obs-tree-label">${escapeHtml(node.name)}</span>`
        row.addEventListener('click', () => {
          state.selectedFolder = node.path
          if (state.collapsedFolders.has(node.path)) {
            state.collapsedFolders.delete(node.path)
          } else {
            state.collapsedFolders.add(node.path)
          }
          renderExplorer()
        })

        const actions = document.createElement('div')
        actions.className = 'obs-tree-folder-actions'

        const addNoteBtn = document.createElement('button')
        addNoteBtn.type = 'button'
        addNoteBtn.className = 'obs-tree-folder-act'
        addNoteBtn.title = `New note in ${node.name}`
        addNoteBtn.innerHTML = ICONS.plus
        addNoteBtn.addEventListener('click', (ev) => {
          ev.stopPropagation()
          state.selectedFolder = node.path
          state.collapsedFolders.delete(node.path)
          if (isPanel) {
            state.banner = { kind: 'new-note', initialPath: `${node.path}/Untitled.md` }
            renderBanner()
          } else {
            void createBlankNoteInLeaf(workspaceLayout.activeLeafId, node.path)
          }
        })

        const moreBtn = document.createElement('button')
        moreBtn.type = 'button'
        moreBtn.className = 'obs-tree-folder-act'
        moreBtn.title = `Folder options for ${node.name}`
        moreBtn.innerHTML = ICONS.more
        moreBtn.addEventListener('click', (ev) => {
          ev.stopPropagation()
          const r = moreBtn.getBoundingClientRect()
          openFolderMenu(node.path, r.right - 140, r.bottom + 4)
        })

        actions.append(addNoteBtn, moreBtn)
        item.append(row, actions)
        item.addEventListener('contextmenu', (ev) => {
          ev.preventDefault()
          state.selectedFolder = node.path
          renderExplorer()
          openFolderMenu(node.path, ev.clientX, ev.clientY)
        })
        // Allow dragging notes onto a folder to move them (with wikilink auto-update!)
        item.addEventListener('dragover', (ev) => {
          ev.preventDefault()
          item.classList.add('is-drop-target')
        })
        item.addEventListener('dragleave', () => {
          item.classList.remove('is-drop-target')
        })
        item.addEventListener('drop', (ev) => {
          item.classList.remove('is-drop-target')
          const raw = ev.dataTransfer?.getData('text/plain')
          if (!raw) return
          try {
            const payload = JSON.parse(raw) as DragPayload
            if (payload.kind === 'note' && payload.notePath) {
              ev.preventDefault()
              ev.stopPropagation()
              const fileName = payload.notePath.split('/').pop()!
              const nextPath = `${node.path}/${fileName}`
              if (nextPath !== payload.notePath) {
                void renameNoteAt(payload.notePath, nextPath)
              }
            }
          } catch {
            // ignore non-note drops
          }
        })
        parent.appendChild(item)
        if (!collapsed && node.children?.length) {
          appendTreeNodes(parent, node.children, depth + 1)
        }
      } else if (node.kind === 'base') {
        const activeTab = getActivePaneTab()
        const isActive = activeTab?.kind === 'base' && activeTab.notePath === node.path
        const row = document.createElement('button')
        row.type = 'button'
        row.className = `obs-tree-note-row obs-tree-base-row${isActive ? ' is-active' : ''}`
        row.style.paddingLeft = `${padLeft + 14}px`
        const label = node.name.replace(/\.base$/i, '')
        row.title = node.path
        row.innerHTML = `${ICONS.base}<span class="obs-tree-label">${escapeHtml(label)}</span><span class="obs-source-pill">Base</span>`
        row.addEventListener('click', () => {
          void openBaseFile(node.path)
        })
        if (!isPanel) {
          row.draggable = true
          row.addEventListener('dragstart', (ev) => {
            const payload: DragPayload = { kind: 'base', basePath: node.path, title: label }
            setExternalDragPayload(payload)
            if (ev.dataTransfer) {
              ev.dataTransfer.effectAllowed = 'copyMove'
              ev.dataTransfer.setData('text/plain', JSON.stringify(payload))
            }
          })
          row.addEventListener('dragend', () => setExternalDragPayload(null))
        }
        parent.appendChild(row)
      } else {
        const isActive = state.activeSource === 'vault' && state.activeNotePath === node.path
        const row = document.createElement('button')
        row.type = 'button'
        row.className = `obs-tree-note-row${isActive ? ' is-active' : ''}`
        row.style.paddingLeft = `${padLeft + 14}px`
        const label = node.name.replace(/\.md$/i, '')
        row.title = node.path
        row.innerHTML = `${ICONS.file}<span class="obs-tree-label">${escapeHtml(label)}</span>`
        row.addEventListener('click', () => {
          void openVaultNote(node.path, { focusNoteView: isPanel })
        })
        row.addEventListener('contextmenu', (ev) => {
          ev.preventDefault()
          openNoteMenu(node.path, ev.clientX, ev.clientY)
        })
        if (!isPanel) {
          row.draggable = true
          row.addEventListener('dragstart', (ev) => {
            const payload: DragPayload = { kind: 'note', notePath: node.path, title: label }
            setExternalDragPayload(payload)
            if (ev.dataTransfer) {
              ev.dataTransfer.effectAllowed = 'copyMove'
              ev.dataTransfer.setData('text/plain', JSON.stringify(payload))
            }
          })
          row.addEventListener('dragend', () => setExternalDragPayload(null))
        }
        parent.appendChild(row)
      }
    }
  }

  function computeLocalSearchHits(
    notes: NoteSummary[],
    query: string,
    tag: string | null
  ): SearchHit[] {
    const q = query.trim().toLowerCase()
    const cleanTag = tag ? tag.replace(/^#/, '').toLowerCase() : null
    const hits: SearchHit[] = []

    for (const note of notes) {
      if (cleanTag) {
        const hasTag = note.tags.some((t) => t.replace(/^#/, '').toLowerCase() === cleanTag)
        if (!hasTag) continue
      }
      if (!q) {
        hits.push({
          path: note.path,
          title: note.title,
          folder: note.folder,
          tags: note.tags,
          snippet: note.tags.length ? note.tags.map((t) => `#${t.replace(/^#/, '')}`).join(' ') : note.path,
          matchType: cleanTag ? 'tag' : 'title'
        })
        continue
      }
      const inTitle = note.title.toLowerCase().includes(q) || note.path.toLowerCase().includes(q)
      const inTag = note.tags.some((t) => t.toLowerCase().includes(q))
      if (inTitle || inTag) {
        hits.push({
          path: note.path,
          title: note.title,
          folder: note.folder,
          tags: note.tags,
          snippet: note.tags.length ? note.tags.map((t) => `#${t.replace(/^#/, '')}`).join(' ') : note.path,
          matchType: inTitle ? 'title' : 'tag'
        })
      }
    }
    return hits
  }

  function renderPreview(): void {
    const existingPaths = buildExistingPathSet(state.snapshot)
    const rendered = renderObsidianMarkdown(state.content, { existingPaths })
    frontmatterWrap.innerHTML = rendered.frontmatterHtml || ''
    markdownBody.innerHTML = rendered.bodyHtml || '<p style="color: var(--obs-fg-muted)">Empty note.</p>'
  }

  function schedulePreviewRender(): void {
    if (previewTimer !== null) window.clearTimeout(previewTimer)
    previewTimer = window.setTimeout(() => {
      previewTimer = null
      renderPreview()
    }, PREVIEW_DEBOUNCE_MS)
  }

  function renderBacklinks(): void {
    if (state.activeSource === 'document') {
      backlinksWrap.classList.add('obs-hidden')
      return
    }
    backlinksWrap.classList.remove('obs-hidden')

    const noteSummary = state.snapshot?.notes.find((n) => n.path === state.activeNotePath)
    const backlinks = state.activeNoteDoc?.backlinks ?? noteSummary?.backlinks ?? []
    const outgoing = state.activeNoteDoc?.outgoingLinks ?? noteSummary?.outgoingLinks ?? []

    backlinksToggle.innerHTML = `
      <span class="obs-backlinks-toggle-left">
        ${state.backlinksOpen ? ICONS.chevronDown : ICONS.chevronRight}
        ${ICONS.link}
        <span>Backlinks</span>
        <span class="obs-backlinks-count">${backlinks.length}</span>
      </span>
      <span class="obs-tree-badge">${outgoing.length} outgoing</span>
    `

    backlinksList.classList.toggle('obs-hidden', !state.backlinksOpen)
    if (!state.backlinksOpen) return

    backlinksList.innerHTML = ''
    if (!backlinks.length) {
      backlinksList.innerHTML = '<div class="obs-backlinks-empty">No other notes link here yet.</div>'
      return
    }

    for (const sourcePath of backlinks) {
      const summary = state.snapshot?.notes.find((n) => n.path === sourcePath)
      const { folder, title } = splitPath(sourcePath)
      const chip = document.createElement('button')
      chip.type = 'button'
      chip.className = 'obs-backlink-chip'
      chip.title = sourcePath
      chip.innerHTML = `${ICONS.file}<span>${escapeHtml(summary?.title || title)}</span>${
        folder ? `<span class="obs-backlink-folder">${escapeHtml(folder)}</span>` : ''
      }`
      chip.addEventListener('click', () => {
        void openVaultNote(sourcePath)
      })
      backlinksList.appendChild(chip)
    }
  }

  // ============================================================================
  // Graph Integration
  // ============================================================================

  function ensureGraphMounted(): void {
    if (graph) return
    graph = new ObsidianGraph(graphCanvas, {
      onSelectNode: (nodeId: string, unresolved?: boolean) => {
        handleGraphNodeSelect(nodeId, unresolved)
      },
      onHoverNode: (node: GraphNode | null) => {
        state.hoveredGraphNode = node
        renderGraphHover()
      }
    })

    if (typeof ResizeObserver !== 'undefined') {
      graphResizeObserver = new ResizeObserver(() => {
        graph?.resize()
      })
      graphResizeObserver.observe(graphStage)
    }

    syncGraphData()
    graph.setFilter(state.searchQuery, state.activeTag ?? undefined)
  }

  function syncGraphData(): void {
    paneWorkspace?.syncGraphs()
    if (!graph || !state.snapshot) return
    const activeId = state.activeSource === 'vault' && state.activeNotePath ? state.activeNotePath : undefined
    graph.setData(state.snapshot.graph.nodes, state.snapshot.graph.edges, activeId)
    graph.setFilter(state.searchQuery, state.activeTag ?? undefined)
    renderGraphHud()
  }

  function renderGraphHud(): void {
    const nodeCount = state.snapshot?.graph.nodes.length ?? 0
    const edgeCount = state.snapshot?.graph.edges.length ?? 0

    graphHudTopLeft.innerHTML = `
      <span class="obs-graph-badge"><strong>${nodeCount}</strong> nodes · <strong>${edgeCount}</strong> links</span>
    `

    if (state.activeTag) {
      const pill = document.createElement('button')
      pill.type = 'button'
      pill.className = 'obs-graph-filter-pill'
      pill.title = 'Clear tag filter'
      pill.innerHTML = `<span>#${escapeHtml(state.activeTag)}</span>${ICONS.x}`
      pill.addEventListener('click', () => toggleTagFilter(state.activeTag!))
      graphHudTopLeft.appendChild(pill)
    }

    if (state.searchQuery.trim()) {
      const pill = document.createElement('button')
      pill.type = 'button'
      pill.className = 'obs-graph-filter-pill'
      pill.title = 'Clear search filter'
      pill.innerHTML = `<span>"${escapeHtml(state.searchQuery.trim())}"</span>${ICONS.x}`
      pill.addEventListener('click', () => {
        searchInput.value = ''
        handleSearchInput('')
      })
      graphHudTopLeft.appendChild(pill)
    }
  }

  function renderGraphHover(): void {
    const node = state.hoveredGraphNode
    if (!node) {
      graphHoverCard.classList.add('obs-hidden')
      return
    }
    graphHoverCard.classList.remove('obs-hidden')
    const metaParts: string[] = []
    if (node.unresolved) {
      metaParts.push('Unresolved link — click to create')
    } else {
      if (node.folder) metaParts.push(node.folder)
      metaParts.push(`${node.degree} ${node.degree === 1 ? 'connection' : 'connections'}`)
      if (node.tags.length) {
        metaParts.push(node.tags.slice(0, 3).map((t) => `#${t.replace(/^#/, '')}`).join(' '))
      }
    }
    graphHoverCard.innerHTML = `
      <div class="obs-graph-hover-title">${escapeHtml(node.label)}</div>
      <div class="obs-graph-hover-meta">${escapeHtml(metaParts.join(' · '))}</div>
    `
  }

  function handleGraphNodeSelect(nodeId: string, unresolved?: boolean): void {
    const notes = state.snapshot?.notes ?? []
    const existing = notes.find((n) => n.path === nodeId)
    if (unresolved || !existing) {
      const suggested = normalizeNotePath(nodeId)
      state.banner = {
        kind: 'create-link',
        targetPath: suggested,
        displayLabel: nodeId.replace(/\.md$/i, '')
      }
      renderBanner()
      return
    }

    if (isPanel) {
      state.panelView = state.lastPanelNoteView
    } else {
      state.editorView = state.lastEditorNoteView
    }
    void openVaultNote(existing.path)
  }

  // ============================================================================
  // Vault & Document Operations
  // ============================================================================

  async function loadSnapshot(force = false): Promise<VaultSnapshot | null> {
    try {
      const snap = await orcaApi.plugin.request('vault.snapshot', force ? { force: true } : undefined)
      state.snapshot = snap
      state.loading = false
      state.error = null
      renderExplorer()
      renderBacklinks()
      renderRightSidebar()
      renderViewChrome()
      syncGraphData()
      paneWorkspace?.syncGraphs()
      return snap
    } catch (err: unknown) {
      state.loading = false
      state.error = err instanceof Error ? err.message : String(err)
      setStatus('error', state.error)
      renderExplorer()
      renderViewChrome()
      return null
    }
  }

  async function openVaultNote(
    path: string,
    opts: { skipFlush?: boolean; focusNoteView?: boolean; showSynced?: boolean; heading?: string } = {}
  ): Promise<void> {
    if (!isPanel) {
      const { title } = splitPath(path)
      const displayTitle = state.snapshot?.notes.find((n) => n.path === path)?.title || title
      workspaceLayout = openTabInLeaf(workspaceLayout, workspaceLayout.activeLeafId, {
        kind: 'note',
        notePath: path,
        title: displayTitle,
        viewMode: 'edit'
      })
      state.banner = null
      renderBanner()
      syncStateFromActivePane()
      renderEditorWorkspace()
      pushNavHistory(path)

      const buf = await loadNoteBuffer(path)
      if (buf && opts.showSynced) {
        markSyncedFromMcp()
      }
      return
    }

    if (!opts.skipFlush && state.dirty) {
      await saveCurrentNote()
    }

    const seq = ++noteLoadSeq
    try {
      const doc = await orcaApi.plugin.request('note.read', { path })
      if (seq !== noteLoadSeq) return

      state.activeSource = 'vault'
      state.activeNotePath = doc.path
      state.activeNoteDoc = doc
      state.content = doc.content
      state.dirty = false
      state.banner = null

      panelLiveEditor?.setContent(doc.content, {
        preserveActiveBlock: false,
        existingPaths: buildExistingPathSet(state.snapshot),
        readOnly: false
      })

      if (opts.focusNoteView && isPanel && state.panelView === 'notes') {
        state.panelView = state.lastPanelNoteView
      }

      if (opts.showSynced) {
        markSyncedFromMcp()
      } else {
        setStatus('saved')
      }

      renderBanner()
      renderBreadcrumb()
      renderExplorer()
      renderPreview()
      renderBacklinks()
      renderViewChrome()

      if (graph) {
        graph.setActiveNode(doc.path)
      }

      if (opts.heading) {
        window.requestAnimationFrame(() => scrollPreviewToHeading(previewPane, opts.heading!))
      }

      // Persist active note path for sidebar <-> main tab handoff
      void orcaApi.storage.set(ACTIVE_NOTE_STORAGE_KEY, doc.path).catch(() => {})
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err)
      setStatus('error', message)
      showToast(`Could not open ${path}`)
    }
  }

  function switchToWorkspaceDocument(): void {
    if (!state.hasWorkspaceDoc) return
    if (!isPanel) {
      const title = getWorkspaceDocTitle(state.docContent)
      workspaceLayout = openTabInLeaf(workspaceLayout, workspaceLayout.activeLeafId, {
        kind: 'document',
        title,
        viewMode: 'edit'
      })
      state.banner = null
      renderBanner()
      syncStateFromActivePane()
      renderEditorWorkspace()
      return
    }
    if (state.dirty && state.activeSource === 'vault') {
      void saveCurrentNote()
    }
    state.activeSource = 'document'
    state.content = state.docContent
    state.dirty = false
    state.banner = null

    panelLiveEditor?.setContent(state.docContent, {
      preserveActiveBlock: false,
      existingPaths: buildExistingPathSet(state.snapshot),
      readOnly: state.docReadOnly
    })
    setStatus(state.docReadOnly ? 'readonly' : 'saved')

    renderBanner()
    renderBreadcrumb()
    renderExplorer()
    renderPreview()
    renderBacklinks()
    renderViewChrome()
  }

  async function saveCurrentNote(): Promise<void> {
    if (!isPanel) {
      const activeTab = getActivePaneTab()
      if (activeTab?.kind === 'note' && activeTab.notePath) {
        await saveNoteBuffer(activeTab.notePath)
        return
      }
      if (activeTab?.kind === 'document') {
        if (!docSession || state.docReadOnly) return
        if (saveTimer !== null) {
          window.clearTimeout(saveTimer)
          saveTimer = null
        }
        setStatus('saving')
        try {
          docSession.change(state.docContent)
          await docSession.flush()
          state.dirty = false
          setStatus('saved')
          paneWorkspace?.syncDirtyIndicators()
        } catch (err: unknown) {
          setStatus('error', err instanceof Error ? err.message : 'Document save failed')
        }
        return
      }
      return
    }

    if (saveTimer !== null) {
      window.clearTimeout(saveTimer)
      saveTimer = null
    }

    if (state.activeSource === 'document') {
      if (!docSession || state.docReadOnly) return
      setStatus('saving')
      try {
        docSession.change(state.content)
        await docSession.flush()
        state.docContent = state.content
        state.dirty = false
        setStatus('saved')
      } catch (err: unknown) {
        setStatus('error', err instanceof Error ? err.message : 'Document save failed')
      }
      return
    }

    const path = state.activeNotePath
    if (!path) return

    const contentToSave = state.content
    setStatus('saving')
    recordOwnWrite(path)

    try {
      const res = await orcaApi.plugin.request('note.write', { path, content: contentToSave })
      if (state.activeNotePath === path) {
        if (state.content === contentToSave) {
          state.dirty = false
          if (state.activeNoteDoc) {
            state.activeNoteDoc = { ...state.activeNoteDoc, content: contentToSave, updatedAt: res.updatedAt }
          }
          setStatus('saved')
        } else {
          // User kept typing while save was in flight
          scheduleAutoSave()
        }
      }
    } catch (err: unknown) {
      setStatus('error', err instanceof Error ? err.message : 'Save failed')
    }
  }

  function scheduleAutoSave(): void {
    if (saveTimer !== null) window.clearTimeout(saveTimer)
    saveTimer = window.setTimeout(() => {
      saveTimer = null
      void saveCurrentNote()
    }, AUTO_SAVE_DELAY_MS)
  }

  function handleContentEdit(nextContent: string, immediatePreview = false): void {
    state.content = nextContent
    if (state.activeSource === 'document') {
      if (state.docReadOnly) return
      state.docContent = nextContent
      state.dirty = true
      docSession?.change(nextContent)
      setStatus('unsaved')
      renderBreadcrumb()
      scheduleAutoSave()
    } else {
      state.dirty = true
      setStatus('unsaved')
      scheduleAutoSave()
    }

    if (immediatePreview) {
      renderPreview()
    } else {
      schedulePreviewRender()
    }
  }

  function openNewNoteBanner(): void {
    const currentFolder =
      state.selectedFolder !== null
        ? state.selectedFolder
        : state.activeSource === 'vault' && state.activeNotePath
          ? splitPath(state.activeNotePath).folder
          : ''
    const initialPath = currentFolder ? `${currentFolder}/Untitled.md` : 'Untitled.md'
    state.banner = { kind: 'new-note', initialPath }
    renderBanner()
  }

  function collectAllBasePaths(nodes: VaultTreeNode[]): string[] {
    const out: string[] = []
    for (const n of nodes) {
      if (n.kind === 'base') out.push(n.path)
      else if (n.kind === 'folder' && n.children?.length) out.push(...collectAllBasePaths(n.children))
    }
    return out
  }

  async function loadBaseBuffer(basePath: string): Promise<void> {
    let buf = baseBuffers.get(basePath)
    if (!buf) {
      buf = { path: basePath, content: '', loading: true, saveTimer: null }
      baseBuffers.set(basePath, buf)
    } else if (!buf.loading && buf.content) {
      return
    }
    buf.loading = true
    renderEditorWorkspace()
    try {
      const doc = await orcaApi.plugin.request('base.read', { path: basePath })
      buf.content = doc.content
      buf.loading = false
      renderEditorWorkspace()
    } catch (err: unknown) {
      buf.loading = false
      showToast(err instanceof Error ? err.message : `Could not open ${basePath}`)
      renderEditorWorkspace()
    }
  }

  async function openBaseFile(basePath: string): Promise<void> {
    if (isPanel) {
      showToast('Open in Tab to use Obsidian Bases')
      return
    }
    const label = basePath.split('/').pop()?.replace(/\.base$/i, '') || 'Base'
    workspaceLayout = openTabInLeaf(workspaceLayout, workspaceLayout.activeLeafId, {
      kind: 'base',
      notePath: basePath,
      title: label,
      viewMode: 'preview'
    })
    syncStateFromActivePane()
    renderEditorWorkspace()
    await loadBaseBuffer(basePath)
  }

  async function createBaseInLeaf(
    leafId: string,
    folderOverride?: string,
    replaceTabId?: string
  ): Promise<void> {
    const targetFolder = folderOverride !== undefined ? folderOverride : state.selectedFolder ?? ''
    const existingBases = collectAllBasePaths(state.snapshot?.tree ?? [])
    const basePath = nextUntitledBasePath(existingBases, targetFolder)
    const label = basePath.split('/').pop()?.replace(/\.base$/i, '') || 'Untitled'
    const initialCfg = defaultBaseConfig(label)
    if (targetFolder) initialCfg.filters.folder = targetFolder
    const initialYaml = serializeBaseYaml(initialCfg)

    try {
      recordOwnWrite(basePath)
      const created = await orcaApi.plugin.request('base.create', {
        path: basePath,
        content: initialYaml
      })
      showToast(`Created ${created.path}`)
      baseBuffers.set(created.path, {
        path: created.path,
        content: created.content,
        loading: false,
        saveTimer: null
      })
      await loadSnapshot(true)

      const tabInput = {
        kind: 'base' as const,
        notePath: created.path,
        title: created.name,
        viewMode: 'preview' as const
      }
      workspaceLayout = replaceTabId
        ? replaceTabInLeaf(workspaceLayout, leafId, replaceTabId, tabInput)
        : openTabInLeaf(workspaceLayout, leafId, tabInput)
      syncStateFromActivePane()
      renderEditorWorkspace()
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      showToast(`Base create failed: ${msg}`)
      setStatus('error', msg)
    }
  }

  async function createBlankNoteInLeaf(
    leafId: string,
    folderOverride?: string,
    replaceTabId?: string
  ): Promise<void> {
    const targetFolder = folderOverride !== undefined ? folderOverride : state.selectedFolder ?? ''
    const existingPaths = (state.snapshot?.notes ?? []).map((n) => n.path)
    const notePath = nextUntitledNotePath(existingPaths, targetFolder)
    try {
      recordOwnWrite(notePath)
      const created = await orcaApi.plugin.request('note.create', {
        path: notePath,
        content: ''
      })
      state.banner = null
      renderBanner()
      showToast(`Created ${created.path}`)
      await loadSnapshot(true)

      const { title } = splitPath(created.path)
      const buf = ensureNoteBuffer(created.path)
      buf.doc = created
      buf.content = created.content
      buf.dirty = false
      buf.loading = false

      const tabInput = {
        kind: 'note' as const,
        notePath: created.path,
        title: created.title || title,
        viewMode: 'edit' as const
      }
      workspaceLayout = replaceTabId
        ? replaceTabInLeaf(workspaceLayout, leafId, replaceTabId, tabInput)
        : openTabInLeaf(workspaceLayout, leafId, tabInput)
      syncStateFromActivePane()
      renderEditorWorkspace()
      window.requestAnimationFrame(() => {
        paneWorkspace?.focusActiveLeafEditor()
      })
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      showToast(`Create failed: ${msg}`)
      setStatus('error', msg)
    }
  }

  function openNoteMenu(notePath: string, x: number, y: number): void {
    closeFolderMenu()
    const menu = document.createElement('div')
    menu.className = 'obs-context-menu'

    const addItem = (label: string, iconHtml: string, onClick: () => void, danger = false) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = `obs-context-menu-item${danger ? ' is-danger' : ''}`
      btn.innerHTML = `${iconHtml}<span>${escapeHtml(label)}</span>`
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation()
        closeFolderMenu()
        onClick()
      })
      menu.appendChild(btn)
    }

    if (!isPanel) {
      addItem('Open in Right Split', ICONS.split, () => {
        const { title } = splitPath(notePath)
        const displayTitle = state.snapshot?.notes.find((n) => n.path === notePath)?.title || title
        workspaceLayout = moveOrSplitTab(
          workspaceLayout,
          { newTab: { kind: 'note', notePath, title: displayTitle, viewMode: 'edit' } },
          workspaceLayout.activeLeafId,
          'right'
        )
        syncStateFromActivePane()
        renderEditorWorkspace()
        void loadNoteBuffer(notePath)
      })
    }
    addItem(
      bookmarks.includes(notePath) ? 'Remove Bookmark' : 'Bookmark Note',
      ICONS.star,
      () => toggleBookmark(notePath)
    )
    addItem('Rename / Move Note', ICONS.edit, () => {
      state.banner = { kind: 'rename-note', path: notePath }
      renderBanner()
    })
    addItem(
      'Delete Note',
      ICONS.trash,
      () => {
        state.banner = { kind: 'delete-note', path: notePath }
        renderBanner()
      },
      true
    )

    document.body.appendChild(menu)
    const rect = menu.getBoundingClientRect()
    menu.style.left = `${Math.min(x, Math.max(8, window.innerWidth - rect.width - 8))}px`
    menu.style.top = `${Math.min(y, Math.max(8, window.innerHeight - rect.height - 8))}px`
    activeFolderMenu = menu

    const onOutside = (ev: MouseEvent) => {
      if (!menu.contains(ev.target as Node)) {
        closeFolderMenu()
        window.removeEventListener('mousedown', onOutside)
      }
    }
    window.setTimeout(() => window.addEventListener('mousedown', onOutside), 0)
  }

  let quickSwitcherEl: HTMLElement | null = null
  function closeQuickSwitcher(): void {
    if (quickSwitcherEl) {
      quickSwitcherEl.remove()
      quickSwitcherEl = null
    }
  }

  function openQuickSwitcher(): void {
    closeQuickSwitcher()
    const backdrop = document.createElement('div')
    backdrop.className = 'obs-modal-backdrop'
    const modal = document.createElement('div')
    modal.className = 'obs-quick-switcher'

    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'obs-qs-input'
    input.placeholder = 'Find or create a note… (Enter: open · Shift+Enter: open in right split)'

    const listEl = document.createElement('div')
    listEl.className = 'obs-qs-list'

    type QsEntry =
      | { kind: 'note'; path: string; title: string; folder: string }
      | { kind: 'base'; path: string; title: string; folder: string }
      | { kind: 'create'; path: string; title: string }

    let selectedIdx = 0
    let entries: QsEntry[] = []

    const computeEntries = (query: string): QsEntry[] => {
      const q = query.trim().toLowerCase()
      const notes: QsEntry[] = (state.snapshot?.notes ?? []).map((n) => ({
        kind: 'note',
        path: n.path,
        title: n.title,
        folder: n.folder
      }))
      const bases: QsEntry[] = collectAllBasePaths(state.snapshot?.tree ?? []).map((p) => ({
        kind: 'base',
        path: p,
        title: p.split('/').pop()?.replace(/\.base$/i, '') || p,
        folder: p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''
      }))
      const all = [...notes, ...bases]
      const filtered = q
        ? all.filter(
            (e) =>
              e.title.toLowerCase().includes(q) ||
              e.path.toLowerCase().includes(q)
          )
        : all.slice(0, 12)

      const out = filtered.slice(0, 12)
      if (q) {
        const candidatePath = normalizeNotePath(query.trim())
        const exact = all.some((e) => e.path.toLowerCase() === candidatePath.toLowerCase())
        if (!exact && candidatePath) {
          out.push({ kind: 'create', path: candidatePath, title: `Create "${candidatePath}"` })
        }
      }
      return out
    }

    const executeEntry = (entry: QsEntry, splitRight: boolean) => {
      closeQuickSwitcher()
      if (entry.kind === 'create') {
        void createAndOpenNote(entry.path)
        return
      }
      if (entry.kind === 'base') {
        if (!isPanel && splitRight) {
          workspaceLayout = moveOrSplitTab(
            workspaceLayout,
            { newTab: { kind: 'base', notePath: entry.path, title: entry.title, viewMode: 'preview' } },
            workspaceLayout.activeLeafId,
            'right'
          )
          syncStateFromActivePane()
          renderEditorWorkspace()
          void loadBaseBuffer(entry.path)
        } else {
          void openBaseFile(entry.path)
        }
        return
      }
      if (!isPanel && splitRight) {
        workspaceLayout = moveOrSplitTab(
          workspaceLayout,
          { newTab: { kind: 'note', notePath: entry.path, title: entry.title, viewMode: 'edit' } },
          workspaceLayout.activeLeafId,
          'right'
        )
        syncStateFromActivePane()
        renderEditorWorkspace()
        void loadNoteBuffer(entry.path)
      } else {
        void openVaultNote(entry.path, { focusNoteView: isPanel })
      }
    }

    const renderList = () => {
      entries = computeEntries(input.value)
      selectedIdx = Math.min(selectedIdx, Math.max(0, entries.length - 1))
      listEl.innerHTML = ''
      if (entries.length === 0) {
        listEl.innerHTML = '<div class="obs-qs-empty">No matching notes.</div>'
        return
      }
      entries.forEach((entry, idx) => {
        const row = document.createElement('button')
        row.type = 'button'
        row.className = `obs-qs-item${idx === selectedIdx ? ' is-selected' : ''}`
        const icon =
          entry.kind === 'create'
            ? ICONS.plus
            : entry.kind === 'base'
              ? ICONS.base
              : ICONS.file
        const sub = entry.kind === 'create' ? 'New note' : entry.folder || '/'
        row.innerHTML = `${icon}<span class="obs-qs-title">${escapeHtml(entry.title)}</span><span class="obs-qs-sub">${escapeHtml(sub)}</span>`
        row.addEventListener('click', (ev) => executeEntry(entry, ev.shiftKey || ev.metaKey || ev.ctrlKey))
        listEl.appendChild(row)
      })
    }

    input.addEventListener('input', () => {
      selectedIdx = 0
      renderList()
    })
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        closeQuickSwitcher()
        return
      }
      if (ev.key === 'ArrowDown' && entries.length) {
        ev.preventDefault()
        selectedIdx = (selectedIdx + 1) % entries.length
        renderList()
        return
      }
      if (ev.key === 'ArrowUp' && entries.length) {
        ev.preventDefault()
        selectedIdx = (selectedIdx - 1 + entries.length) % entries.length
        renderList()
        return
      }
      if (ev.key === 'Enter' && entries[selectedIdx]) {
        ev.preventDefault()
        executeEntry(entries[selectedIdx], ev.shiftKey || ev.metaKey || ev.ctrlKey)
      }
    })

    backdrop.addEventListener('mousedown', (ev) => {
      if (ev.target === backdrop) closeQuickSwitcher()
    })

    modal.append(input, listEl)
    backdrop.appendChild(modal)
    document.body.appendChild(backdrop)
    quickSwitcherEl = backdrop
    renderList()
    window.requestAnimationFrame(() => input.focus())
  }

  function openCommandPalette(): void {
    closeQuickSwitcher()
    const backdrop = document.createElement('div')
    backdrop.className = 'obs-modal-backdrop'
    const modal = document.createElement('div')
    modal.className = 'obs-quick-switcher'

    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'obs-qs-input'
    input.placeholder = 'Type a command… (Vault Studio Command Palette)'

    const listEl = document.createElement('div')
    listEl.className = 'obs-qs-list'

    const commands: Array<{ title: string; shortcut?: string; run: () => void }> = [
      { title: "Daily Note: Open Today's Daily Note", run: () => void openDailyNote() },
      { title: 'Quick Switcher: Open Note or Base', shortcut: '⌘O', run: () => openQuickSwitcher() },
      {
        title: 'Find & Replace in Current Note',
        shortcut: '⌘F',
        run: () => {
          state.banner = { kind: 'find-replace' }
          renderBanner()
        }
      },
      {
        title: 'New Tab Launcher',
        run: () => {
          if (!isPanel) {
            workspaceLayout = openTabInLeaf(workspaceLayout, workspaceLayout.activeLeafId, {
              kind: 'new-tab',
              title: 'New Tab',
              viewMode: 'edit'
            })
            syncStateFromActivePane()
            renderEditorWorkspace()
          }
        }
      },
      {
        title: 'New Blank Markdown Note',
        run: () => {
          if (isPanel) openNewNoteBanner()
          else void createBlankNoteInLeaf(workspaceLayout.activeLeafId)
        }
      },
      {
        title: 'New Base (.base)',
        run: () => {
          if (!isPanel) void createBaseInLeaf(workspaceLayout.activeLeafId)
        }
      },
      {
        title: 'New Folder',
        run: () => {
          state.banner = { kind: 'new-folder', parentFolder: state.selectedFolder ?? '' }
          renderBanner()
        }
      },
      {
        title: 'Graph View: Open on Right Split',
        run: () => {
          if (!isPanel) {
            workspaceLayout = openGraphOnRight(workspaceLayout)
            syncStateFromActivePane()
            renderEditorWorkspace()
          }
        }
      },
      {
        title: 'Bookmark: Toggle Bookmark for Current Note',
        run: () => {
          if (state.activeSource === 'vault' && state.activeNotePath) {
            toggleBookmark(state.activeNotePath)
          }
        }
      },
      {
        title: 'Note: Rename / Move Current Note & Update Links',
        run: () => {
          if (state.activeSource === 'vault' && state.activeNotePath) {
            state.banner = { kind: 'rename-note', path: state.activeNotePath }
            renderBanner()
          }
        }
      },
      {
        title: 'Right Sidebar: Show Backlinks',
        run: () => {
          state.rightSidebarTab = 'backlinks'
          for (const [k, b] of rightSidebarTabButtons.entries()) b.classList.toggle('is-active', k === 'backlinks')
          setRightSidebar(false)
          renderRightSidebar()
        }
      },
      {
        title: 'Right Sidebar: Show Outline',
        run: () => {
          state.rightSidebarTab = 'outline'
          for (const [k, b] of rightSidebarTabButtons.entries()) b.classList.toggle('is-active', k === 'outline')
          setRightSidebar(false)
          renderRightSidebar()
        }
      },
      {
        title: 'Right Sidebar: Show Local Graph',
        run: () => {
          state.rightSidebarTab = 'local-graph'
          for (const [k, b] of rightSidebarTabButtons.entries()) b.classList.toggle('is-active', k === 'local-graph')
          setRightSidebar(false)
          renderRightSidebar()
        }
      },
      {
        title: 'Toggle Left File Explorer Sidebar',
        run: () => {
          setLeftSidebar(!state.sidebarCollapsed)
        }
      },
      {
        title: 'Toggle Right Sidebar',
        run: () => {
          setRightSidebar(!state.rightSidebarCollapsed)
        }
      },
      { title: 'Navigate Back', shortcut: '⌘[', run: () => navigateHistory(-1) },
      { title: 'Navigate Forward', shortcut: '⌘]', run: () => navigateHistory(1) },
      { title: 'Refresh Vault Index', run: () => void loadSnapshot(true).then(() => showToast('Vault refreshed')) }
    ]

    let selectedIdx = 0
    let filtered = commands

    const renderList = () => {
      const q = input.value.trim().toLowerCase()
      filtered = q ? commands.filter((c) => c.title.toLowerCase().includes(q)) : commands
      selectedIdx = Math.min(selectedIdx, Math.max(0, filtered.length - 1))
      listEl.innerHTML = ''
      if (filtered.length === 0) {
        listEl.innerHTML = '<div class="obs-qs-empty">No matching commands.</div>'
        return
      }
      filtered.forEach((cmd, idx) => {
        const row = document.createElement('button')
        row.type = 'button'
        row.className = `obs-qs-item${idx === selectedIdx ? ' is-selected' : ''}`
        row.innerHTML = `${ICONS.command}<span class="obs-qs-title">${escapeHtml(cmd.title)}</span>${cmd.shortcut ? `<span class="obs-qs-kbd">${escapeHtml(cmd.shortcut)}</span>` : ''}`
        row.addEventListener('click', () => {
          closeQuickSwitcher()
          cmd.run()
        })
        listEl.appendChild(row)
      })
    }

    input.addEventListener('input', () => {
      selectedIdx = 0
      renderList()
    })
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        closeQuickSwitcher()
        return
      }
      if (ev.key === 'ArrowDown' && filtered.length) {
        ev.preventDefault()
        selectedIdx = (selectedIdx + 1) % filtered.length
        renderList()
        return
      }
      if (ev.key === 'ArrowUp' && filtered.length) {
        ev.preventDefault()
        selectedIdx = (selectedIdx - 1 + filtered.length) % filtered.length
        renderList()
        return
      }
      if (ev.key === 'Enter' && filtered[selectedIdx]) {
        ev.preventDefault()
        const cmd = filtered[selectedIdx]
        closeQuickSwitcher()
        cmd.run()
      }
    })

    backdrop.addEventListener('mousedown', (ev) => {
      if (ev.target === backdrop) closeQuickSwitcher()
    })

    modal.append(input, listEl)
    backdrop.appendChild(modal)
    document.body.appendChild(backdrop)
    quickSwitcherEl = backdrop
    renderList()
    window.requestAnimationFrame(() => input.focus())
  }

  async function renameNoteAt(oldPath: string, newPath: string): Promise<void> {
    const oldBuf = noteBuffers.get(oldPath)
    if (oldBuf?.dirty) {
      await saveNoteBuffer(oldPath)
    }
    try {
      recordOwnWrite(newPath)
      const res = await orcaApi.plugin.request('note.rename', {
        oldPath,
        newPath,
        updateLinks: true
      })
      state.banner = null
      renderBanner()

      const updatedMsg =
        res.updatedFiles > 0 ? ` (updated ${res.updatedFiles} linked note${res.updatedFiles === 1 ? '' : 's'})` : ''
      showToast(`Renamed to ${res.path}${updatedMsg}`)

      const { title } = splitPath(res.path)
      if (oldBuf) {
        noteBuffers.delete(oldPath)
        noteBuffers.set(res.path, {
          ...oldBuf,
          path: res.path,
          doc: oldBuf.doc ? { ...oldBuf.doc, path: res.path, title } : null
        })
      }

      if (!isPanel) {
        const remap = (node: typeof workspaceLayout.root): typeof workspaceLayout.root => {
          if (node.kind === 'split') {
            return { ...node, first: remap(node.first), second: remap(node.second) }
          }
          return {
            ...node,
            tabs: node.tabs.map((t) =>
              t.kind === 'note' && t.notePath === oldPath
                ? { ...t, notePath: res.path, title }
                : t
            )
          }
        }
        workspaceLayout = { ...workspaceLayout, root: remap(workspaceLayout.root) }
        await loadSnapshot(true)
        syncStateFromActivePane()
        renderEditorWorkspace()
      } else {
        await loadSnapshot(true)
        if (state.activeNotePath === oldPath) {
          await openVaultNote(res.path, { skipFlush: true })
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      showToast(`Rename failed: ${msg}`)
      setStatus('error', msg)
    }
  }

  async function createFolderAt(folderPath: string): Promise<void> {
    try {
      const res = await orcaApi.plugin.request('folder.create', { path: folderPath })
      state.banner = null
      state.selectedFolder = res.path
      state.collapsedFolders.delete(res.path)
      renderBanner()
      showToast(`Created folder ${res.path}`)
      await loadSnapshot(true)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      showToast(`Folder create failed: ${msg}`)
      setStatus('error', msg)
    }
  }

  async function renameFolderAt(oldPath: string, newPath: string): Promise<void> {
    try {
      const res = await orcaApi.plugin.request('folder.rename', { oldPath, newPath })
      state.banner = null
      if (state.selectedFolder === oldPath) {
        state.selectedFolder = res.path
      } else if (state.selectedFolder?.startsWith(`${oldPath}/`)) {
        state.selectedFolder = `${res.path}${state.selectedFolder.slice(oldPath.length)}`
      }
      renderBanner()
      showToast(`Renamed folder to ${res.path}`)

      const prefix = `${oldPath}/`
      // Remap open note buffers
      for (const [bufPath, buf] of Array.from(noteBuffers.entries())) {
        if (bufPath.startsWith(prefix)) {
          const updatedPath = `${res.path}/${bufPath.slice(prefix.length)}`
          noteBuffers.delete(bufPath)
          noteBuffers.set(updatedPath, {
            ...buf,
            path: updatedPath,
            doc: buf.doc ? { ...buf.doc, path: updatedPath } : null
          })
        }
      }
      // Remap open tabs in layout
      const remapTabs = (node: typeof workspaceLayout.root): typeof workspaceLayout.root => {
        if (node.kind === 'split') {
          return { ...node, first: remapTabs(node.first), second: remapTabs(node.second) }
        }
        return {
          ...node,
          tabs: node.tabs.map((t) =>
            t.kind === 'note' && t.notePath?.startsWith(prefix)
              ? { ...t, notePath: `${res.path}/${t.notePath.slice(prefix.length)}` }
              : t
          )
        }
      }
      workspaceLayout = { ...workspaceLayout, root: remapTabs(workspaceLayout.root) }

      await loadSnapshot(true)
      if (!isPanel) {
        syncStateFromActivePane()
        renderEditorWorkspace()
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      showToast(`Folder rename failed: ${msg}`)
      setStatus('error', msg)
    }
  }

  async function deleteFolderAt(folderPath: string): Promise<void> {
    try {
      await orcaApi.plugin.request('folder.delete', { path: folderPath })
      state.banner = null
      if (state.selectedFolder === folderPath || state.selectedFolder?.startsWith(`${folderPath}/`)) {
        state.selectedFolder = null
      }
      renderBanner()
      showToast(`Deleted folder ${folderPath}`)

      const prefix = `${folderPath}/`
      for (const bufPath of Array.from(noteBuffers.keys())) {
        if (bufPath.startsWith(prefix)) {
          const buf = noteBuffers.get(bufPath)
          if (buf?.saveTimer !== null && buf?.saveTimer !== undefined) {
            window.clearTimeout(buf.saveTimer)
          }
          noteBuffers.delete(bufPath)
        }
      }

      if (!isPanel) {
        for (const leaf of listLeaves(workspaceLayout.root)) {
          for (const tab of leaf.tabs) {
            if (tab.kind === 'note' && tab.notePath?.startsWith(prefix)) {
              workspaceLayout = closeTab(workspaceLayout, leaf.id, tab.id)
            }
          }
        }
        syncStateFromActivePane()
        renderEditorWorkspace()
      }

      await loadSnapshot(true)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      showToast(`Folder delete failed: ${msg}`)
      setStatus('error', msg)
    }
  }

  async function createAndOpenNote(notePath: string): Promise<void> {
    const normalized = normalizeNotePath(notePath)
    if (!normalized) return
    try {
      recordOwnWrite(normalized)
      const created = await orcaApi.plugin.request('note.create', {
        path: normalized,
        content: defaultNewNoteContent(normalized)
      })
      state.banner = null
      renderBanner()
      showToast(`Created ${created.path}`)
      await loadSnapshot(true)
      if (isPanel) {
        state.panelView = 'edit'
        state.lastPanelNoteView = 'edit'
      } else if (state.editorView === 'graph') {
        state.editorView = state.lastEditorNoteView
      }
      await openVaultNote(created.path, { skipFlush: true })
      window.requestAnimationFrame(() => {
        if (isPanel) {
          panelLiveEditor?.focusBlock(0, 'end')
        } else {
          paneWorkspace?.focusActiveLeafEditor()
        }
      })
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      showToast(`Create failed: ${msg}`)
      setStatus('error', msg)
    }
  }

  async function deleteNote(notePath: string): Promise<void> {
    try {
      recordOwnWrite(notePath)
      await orcaApi.plugin.request('note.delete', { path: notePath })
      state.banner = null
      renderBanner()
      showToast(`Deleted ${notePath}`)

      const snap = await loadSnapshot(true)
      if (!isPanel) {
        noteBuffers.delete(notePath)
        for (const leaf of listLeaves(workspaceLayout.root)) {
          for (const tab of leaf.tabs) {
            if (tab.kind === 'note' && tab.notePath === notePath) {
              workspaceLayout = closeTab(workspaceLayout, leaf.id, tab.id)
            }
          }
        }
        syncStateFromActivePane()
        renderEditorWorkspace()
        return
      }
      if (state.activeNotePath === notePath) {
        state.activeNotePath = null
        state.activeNoteDoc = null
        state.content = ''
        state.dirty = false
        panelLiveEditor?.setContent('', { preserveActiveBlock: false })

        const nextPath = snap ? pickInitialNote(snap, null) : null
        if (nextPath) {
          await openVaultNote(nextPath, { skipFlush: true })
        } else {
          renderBreadcrumb()
          renderPreview()
          renderBacklinks()
          renderViewChrome()
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      showToast(`Delete failed: ${msg}`)
      setStatus('error', msg)
    }
  }

  function toggleTagFilter(tag: string): void {
    const clean = tag.replace(/^#/, '')
    state.activeTag = state.activeTag === clean ? null : clean
    if (isPanel && state.panelView !== 'notes' && state.panelView !== 'graph') {
      state.panelView = 'notes'
    }
    triggerSearch()
    renderViewChrome()
    graph?.setFilter(state.searchQuery, state.activeTag ?? undefined)
    renderGraphHud()
  }

  function handleSearchInput(value: string): void {
    state.searchQuery = value
    searchClearBtn.classList.toggle('obs-hidden', !value)
    triggerSearch()
    graph?.setFilter(state.searchQuery, state.activeTag ?? undefined)
    renderGraphHud()
  }

  function triggerSearch(): void {
    const q = state.searchQuery.trim()
    const tag = state.activeTag

    if (!q && !tag) {
      state.searchHits = null
      renderExplorer()
      return
    }

    // Immediate local preview while waiting for full-text worker search
    if (state.snapshot) {
      state.searchHits = computeLocalSearchHits(state.snapshot.notes, q, tag)
      renderExplorer()
    }

    if (searchTimer !== null) window.clearTimeout(searchTimer)
    searchTimer = window.setTimeout(() => {
      searchTimer = null
      const seq = ++searchRequestSeq
      void orcaApi.plugin
        .request('note.search', { query: q, tag: tag ?? undefined })
        .then((res) => {
          if (seq !== searchRequestSeq) return
          state.searchHits = res.hits
          renderExplorer()
        })
        .catch(() => {
          // Keep local search hits on worker error
        })
    }, SEARCH_DEBOUNCE_MS)
  }

  // ============================================================================
  // Live MCP & Disk Sync Handler
  // ============================================================================

  function handleVaultChanged(ev: VaultChangedEvent): void {
    if (ev.reason === 'write' && isOwnRecentWrite(ev.path)) {
      // Quietly refresh metadata/graph after our own save without showing MCP sync badge
      scheduleSnapshotRefresh(false, ev)
      return
    }
    scheduleSnapshotRefresh(true, ev)
  }

  function scheduleSnapshotRefresh(external: boolean, ev: VaultChangedEvent): void {
    if (refreshTimer !== null) window.clearTimeout(refreshTimer)
    refreshTimer = window.setTimeout(() => {
      refreshTimer = null
      void performLiveSync(external, ev)
    }, SNAPSHOT_REFRESH_DEBOUNCE_MS)
  }

  async function performLiveSync(external: boolean, ev: VaultChangedEvent): Promise<void> {
    const snap = await loadSnapshot(true)
    if (!snap) return

    if (state.searchQuery.trim() || state.activeTag) {
      triggerSearch()
    }

    if (!external) return

    if (!isPanel) {
      // Refresh all open note buffers across split panes
      for (const [bufPath, buf] of noteBuffers.entries()) {
        const exists = snap.notes.some((n) => n.path === bufPath)
        if (!exists || (ev.reason === 'delete' && ev.path === bufPath)) {
          if (state.activeNotePath === bufPath) {
            state.banner = { kind: 'deleted-externally', path: bufPath }
            renderBanner()
          }
          continue
        }
        const mightAffect =
          ev.reason === 'watch' || ev.reason === 'settings' || !ev.path || ev.path === bufPath
        if (!mightAffect) continue
        try {
          const fresh = await orcaApi.plugin.request('note.read', { path: bufPath })
          if (fresh.content === buf.content) {
            buf.doc = fresh
            continue
          }
          if (!buf.dirty) {
            buf.doc = fresh
            buf.content = fresh.content
            if (state.activeNotePath === bufPath) {
              state.activeNoteDoc = fresh
              state.content = fresh.content
            }
            paneWorkspace?.syncTabContent({ kind: 'note', notePath: bufPath })
            markSyncedFromMcp()
          } else if (state.activeNotePath === bufPath) {
            state.banner = { kind: 'external-conflict', path: bufPath }
            renderBanner()
          }
        } catch {
          // ignore transient read race
        }
      }
      return
    }

    if (state.activeSource !== 'vault') return

    // If no note was open yet and notes appeared, open one automatically
    if (!state.activeNotePath && snap.notes.length > 0) {
      const initial = pickInitialNote(snap, null)
      if (initial) {
        await openVaultNote(initial, { skipFlush: true, showSynced: true })
      }
      return
    }

    const currentPath = state.activeNotePath
    if (!currentPath) return

    const stillExists = snap.notes.some((n) => n.path === currentPath)
    if (!stillExists || (ev.reason === 'delete' && ev.path === currentPath)) {
      state.banner = { kind: 'deleted-externally', path: currentPath }
      renderBanner()
      return
    }

    const mightAffectCurrent =
      ev.reason === 'watch' || ev.reason === 'settings' || !ev.path || ev.path === currentPath
    if (!mightAffectCurrent) return

    try {
      const fresh = await orcaApi.plugin.request('note.read', { path: currentPath })
      if (state.activeNotePath !== currentPath) return

      if (fresh.content === state.content) {
        // Still update frontmatter/backlinks metadata cleanly
        state.activeNoteDoc = fresh
        renderBacklinks()
        renderBreadcrumb()
        return
      }

      if (!state.dirty) {
        state.activeNoteDoc = fresh
        state.content = fresh.content
        panelLiveEditor?.setContent(fresh.content, {
          preserveActiveBlock: true,
          existingPaths: buildExistingPathSet(state.snapshot)
        })

        renderPreview()
        renderBacklinks()
        renderBreadcrumb()
        markSyncedFromMcp()
      } else {
        state.banner = { kind: 'external-conflict', path: currentPath }
        renderBanner()
      }
    } catch {
      // Ignore transient read race during external write
    }
  }

  // ============================================================================
  // Event Wiring
  // ============================================================================

  // View Switchers
  for (const [viewKey, btn] of viewSwitchButtons.entries()) {
    btn.addEventListener('click', () => {
      if (isPanel) {
        const next = viewKey as PanelView
        state.panelView = next
        if (next === 'edit' || next === 'preview') {
          state.lastPanelNoteView = next
        }
      } else {
        const next = viewKey as EditorView
        state.editorView = next
        if (next === 'edit' || next === 'split' || next === 'preview') {
          state.lastEditorNoteView = next
        }
      }
      renderViewChrome()
    })
  }

  sidebarToggleBtn?.addEventListener('click', () => {
    setLeftSidebar(!state.sidebarCollapsed)
  })

  newNoteBtn.addEventListener('click', () => openNewNoteBanner())

  refreshBtn.addEventListener('click', () => {
    void loadSnapshot(true).then(() => showToast('Vault refreshed'))
  })

  deleteNoteBtn.addEventListener('click', () => {
    if (state.activeSource !== 'vault' || !state.activeNotePath) return
    state.banner = { kind: 'delete-note', path: state.activeNotePath }
    renderBanner()
  })

  openInTabBtn?.addEventListener('click', () => {
    void orcaApi.plugin
      .request('studio.openTab', { notePath: state.activeNotePath ?? undefined })
      .then((res) => {
        if (res.fallback) {
          showToast(`Prepared ${res.openedPath} — open it in Orca to view tab`)
        } else {
          showToast('Opened Vault Studio tab')
        }
      })
      .catch((err: unknown) => {
        showToast(err instanceof Error ? err.message : 'Could not open tab')
      })
  })

  workspaceDocBtn.addEventListener('click', () => {
    switchToWorkspaceDocument()
  })
  if (!isPanel) {
    workspaceDocBtn.draggable = true
    workspaceDocBtn.addEventListener('dragstart', (ev) => {
      const payload: DragPayload = {
        kind: 'document',
        title: getWorkspaceDocTitle(state.docContent)
      }
      setExternalDragPayload(payload)
      if (ev.dataTransfer) {
        ev.dataTransfer.effectAllowed = 'copyMove'
        ev.dataTransfer.setData('text/plain', JSON.stringify(payload))
      }
    })
    workspaceDocBtn.addEventListener('dragend', () => setExternalDragPayload(null))
  }

  searchInput.addEventListener('input', () => {
    handleSearchInput(searchInput.value)
  })

  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && searchInput.value) {
      e.preventDefault()
      searchInput.value = ''
      handleSearchInput('')
    }
  })

  searchClearBtn.addEventListener('click', () => {
    searchInput.value = ''
    handleSearchInput('')
    searchInput.focus()
  })

  // Clicking empty background of tree clears selectedFolder back to vault root
  treeScroll.addEventListener('click', (ev) => {
    if (ev.target === treeScroll && state.selectedFolder !== null) {
      state.selectedFolder = null
      renderExplorer()
    }
  })

  // Global Keyboard Shortcuts (Cmd/Ctrl+S immediate save, Cmd/Ctrl+K search focus)
  const onGlobalKeyDown = (e: KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault()
      void saveCurrentNote()
      return
    }
    if (mod && e.key.toLowerCase() === 'p') {
      e.preventDefault()
      openCommandPalette()
      return
    }
    if (mod && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      state.banner = { kind: 'find-replace' }
      renderBanner()
      return
    }
    if (mod && e.key === '[') {
      e.preventDefault()
      navigateHistory(-1)
      return
    }
    if (mod && e.key === ']') {
      e.preventDefault()
      navigateHistory(1)
      return
    }
    if (mod && e.key.toLowerCase() === 'o') {
      e.preventDefault()
      openQuickSwitcher()
      return
    }
    if (mod && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      if (!isPanel && state.sidebarCollapsed) {
        setLeftSidebar(false)
      }
      searchInput.focus()
      searchInput.select()
    }
  }
  window.addEventListener('keydown', onGlobalKeyDown)

  // Delegated Preview Interactions (Wikilinks, Tags, Checkboxes, External Links)
  previewPane.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null
    if (!target) return

    // 1. Checkboxes (handled on click/change — ignore here if input itself)
    if (target instanceof HTMLInputElement && target.type === 'checkbox') {
      return
    }

    // 2. Tags
    const tagEl = target.closest<HTMLElement>('[data-tag], .os-tag, .obs-tag, .md-tag, a.tag, span.tag')
    if (tagEl) {
      e.preventDefault()
      const rawTag = (tagEl.dataset.tag || tagEl.textContent || '').trim().replace(/^#/, '')
      if (rawTag) toggleTagFilter(rawTag)
      return
    }

    // 3. Wikilinks
    const wikiEl = target.closest<HTMLElement>(
      '[data-wikilink], [data-target], [data-note-link], .os-wikilink, .obs-wikilink, .wikilink, .internal-link'
    )
    if (wikiEl) {
      e.preventDefault()
      const rawTarget =
        wikiEl.dataset.wikilink ||
        wikiEl.dataset.target ||
        wikiEl.dataset.noteLink ||
        wikiEl.dataset.link ||
        wikiEl.getAttribute('href')?.replace(/^(wikilink:|obsidian:\/\/)/i, '') ||
        wikiEl.textContent?.trim() ||
        ''
      const explicitHeading = wikiEl.dataset.wikilinkHeading?.trim() || undefined

      const currentFolder =
        state.activeSource === 'vault' && state.activeNotePath
          ? splitPath(state.activeNotePath).folder
          : ''
      const resolved = resolveWikilinkTarget(rawTarget, state.snapshot?.notes ?? [], currentFolder)
      const targetHeading = explicitHeading ?? resolved.heading

      if (!resolved.resolvedPath && targetHeading && !resolved.suggestedPath) {
        scrollPreviewToHeading(previewPane, targetHeading)
        return
      }

      if (resolved.resolvedPath) {
        void openVaultNote(resolved.resolvedPath, { heading: targetHeading })
      } else if (resolved.suggestedPath) {
        state.banner = {
          kind: 'create-link',
          targetPath: resolved.suggestedPath,
          displayLabel: resolved.displayLabel || resolved.suggestedPath
        }
        renderBanner()
      }
      return
    }

    // 4. External HTTP(S) / mailto links
    const anchor = target.closest<HTMLAnchorElement>('a[href]')
    if (anchor) {
      const href = anchor.getAttribute('href') || ''
      if (/^(https?:|mailto:)/i.test(href)) {
        e.preventDefault()
        void orcaApi.shell?.openExternal(href)
      } else if (href.startsWith('#')) {
        e.preventDefault()
        scrollPreviewToHeading(previewPane, decodeURIComponent(href.slice(1)))
      }
    }
  })

  previewPane.addEventListener('change', (e) => {
    const target = e.target
    if (!(target instanceof HTMLInputElement) || target.type !== 'checkbox') return
    if (state.activeSource === 'document' && state.docReadOnly) {
      target.checked = !target.checked
      return
    }

    const attrIndex = target.dataset.checkboxIndex ?? target.dataset.taskIndex ?? target.dataset.index
    let checkboxIndex = attrIndex !== undefined ? Number.parseInt(attrIndex, 10) : Number.NaN
    if (!Number.isFinite(checkboxIndex) || checkboxIndex < 0) {
      const all = Array.from(markdownBody.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
      checkboxIndex = all.indexOf(target)
    }
    if (checkboxIndex < 0) return

    const updated = toggleCheckboxInSource(state.content, checkboxIndex)
    if (updated !== state.content) {
      panelLiveEditor?.setContent(updated, {
        preserveActiveBlock: false,
        existingPaths: buildExistingPathSet(state.snapshot)
      })
      handleContentEdit(updated, true)
    }
  })

  // Backlinks Toggle
  backlinksToggle.addEventListener('click', () => {
    state.backlinksOpen = !state.backlinksOpen
    renderBacklinks()
  })

  // Graph Zoom Controls
  zoomInBtn.addEventListener('click', () => graph?.zoomIn())
  zoomOutBtn.addEventListener('click', () => graph?.zoomOut())
  zoomResetBtn.addEventListener('click', () => graph?.resetView())

  // Clicking note title in breadcrumb triggers quick rename
  crumbEl.addEventListener('click', () => {
    if (state.activeSource === 'vault' && state.activeNotePath) {
      state.banner = { kind: 'rename-note', path: state.activeNotePath }
      renderBanner()
    }
  })

  // Orca Theme & Worker & Storage Subscriptions
  disposables.push(
    orcaApi.on('theme', () => {
      graph?.refreshTheme()
      localGraph?.refreshTheme()
      paneWorkspace?.refreshGraphThemes()
    })
  )

  disposables.push(
    orcaApi.plugin.on('vault.changed', (ev) => {
      handleVaultChanged(ev)
    })
  )

  disposables.push(
    orcaApi.storage.onDidChange((change) => {
      if (change.key !== ACTIVE_NOTE_STORAGE_KEY) return
      if (state.activeSource !== 'vault' || state.dirty) return
      void orcaApi.storage.get(ACTIVE_NOTE_STORAGE_KEY).then((val) => {
        if (typeof val === 'string' && val && val !== state.activeNotePath) {
          const exists = state.snapshot?.notes.some((n) => n.path === val)
          if (exists) {
            void openVaultNote(val, { skipFlush: true })
          }
        }
      })
    })
  )

  const cleanup = () => {
    if (saveTimer !== null) window.clearTimeout(saveTimer)
    if (previewTimer !== null) window.clearTimeout(previewTimer)
    if (searchTimer !== null) window.clearTimeout(searchTimer)
    if (refreshTimer !== null) window.clearTimeout(refreshTimer)
    if (toastTimer !== null) window.clearTimeout(toastTimer)
    if (syncedBadgeTimer !== null) window.clearTimeout(syncedBadgeTimer)
    for (const buf of noteBuffers.values()) {
      if (buf.saveTimer !== null) window.clearTimeout(buf.saveTimer)
    }
    window.removeEventListener('keydown', onGlobalKeyDown)
    window.removeEventListener('resize', handleViewportResize)
    shellResizeObserver?.disconnect()
    graphResizeObserver?.disconnect()
    graph?.destroy()
    disposeLocalGraph()
    closeQuickSwitcher()
    closeFolderMenu()
    panelLiveEditor?.destroy()
    paneWorkspace?.destroy()
    docSession?.dispose()
    for (const d of disposables) {
      d.dispose()
    }
  }
  window.addEventListener('pagehide', cleanup, { once: true })

  // ============================================================================
  // Bootstrap: Check Custom Editor Document vs Vault Studio Tab
  // ============================================================================

  renderViewChrome()
  renderBreadcrumb()

  let ovaultNoteHint: string | undefined

  if (!isPanel && orcaApi.document) {
    try {
      const initialDoc = await orcaApi.document.get()
      const inspected = inspectEditorDocument(initialDoc)
      if (inspected.isOvault) {
        ovaultNoteHint = inspected.notePathHint
        disposables.push(
          orcaApi.document.onDidChange((nextDoc) => {
            const nextHint = extractOvaultHint(nextDoc)
            if (
              nextHint &&
              state.activeSource === 'vault' &&
              nextHint !== state.activeNotePath &&
              !state.dirty
            ) {
              const exists = state.snapshot?.notes.some((n) => n.path === nextHint)
              if (exists) {
                void openVaultNote(nextHint, { skipFlush: true })
              }
            }
          })
        )
      } else {
        // Opened on a regular workspace .md file — bind EditorSession while still loading vault!
        const session = await orcaApi.document.session<string>({ debounceMs: 350 })
        docSession = session
        state.hasWorkspaceDoc = true
        state.docReadOnly = session.readOnly
        state.docContent = session.value
        state.activeSource = 'document'
        state.content = session.value
        setStatus(session.readOnly ? 'readonly' : 'saved')

        if (!isPanel) {
          workspaceLayout = openTabInLeaf(workspaceLayout, workspaceLayout.activeLeafId, {
            kind: 'document',
            title: getWorkspaceDocTitle(session.value),
            viewMode: 'edit'
          })
          renderEditorWorkspace()
        }

        disposables.push(
          session.onReplace((nextText) => {
            state.docContent = nextText
            if (state.activeSource === 'document') {
              state.content = nextText
              state.dirty = false
              panelLiveEditor?.setContent(nextText, { preserveActiveBlock: true })
              paneWorkspace?.syncTabContent({ kind: 'document' })
              renderPreview()
              renderBreadcrumb()
              markSyncedFromMcp()
            }
          })
        )

        renderBreadcrumb()
        renderPreview()
        renderBacklinks()
        renderViewChrome()
      }
    } catch {
      // Fallback gracefully to vault studio mode
    }
  }

  const [snapshot, storedActivePath, storedBookmarks] = await Promise.all([
    loadSnapshot(false),
    orcaApi.storage.get(ACTIVE_NOTE_STORAGE_KEY).catch(() => null),
    orcaApi.storage.get(BOOKMARKS_STORAGE_KEY).catch(() => null)
  ])
  if (Array.isArray(storedBookmarks)) {
    bookmarks = storedBookmarks.filter((x): x is string => typeof x === 'string')
    renderExplorer()
    updateNavAndBookmarkButtons()
  }

  if (state.activeSource === 'vault' && snapshot && snapshot.exists) {
    const preferred =
      ovaultNoteHint || (typeof storedActivePath === 'string' ? storedActivePath : null)
    const initialPath = pickInitialNote(snapshot, preferred)
    if (initialPath) {
      await openVaultNote(initialPath, { skipFlush: true })
    } else {
      renderViewChrome()
    }
  }
}
