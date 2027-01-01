import type { GraphNode, NoteSummary, VaultSnapshot } from '../protocol.ts'
import { mountBaseView } from './base-view.ts'
import { ObsidianGraph } from './graph.ts'
import {
  computeDropZone,
  listLeaves,
  type DropZone,
  type LayoutNode,
  type LeafNode,
  type PaneViewMode,
  type SplitNode,
  type TabItem,
  type WorkspaceLayout,
} from './layout.ts'
import { LivePreviewEditor } from './live-editor.ts'
import { renderObsidianMarkdown, toggleCheckboxInSource } from './markdown.ts'

export type DragPayload =
  | { kind: 'tab'; leafId: string; tabId: string }
  | { kind: 'note'; notePath: string; title: string }
  | { kind: 'base'; basePath: string; title: string }
  | { kind: 'document'; title: string }

export interface PaneNoteViewData {
  content: string
  dirty: boolean
  readOnly: boolean
  loading: boolean
  backlinks: NoteSummary[]
}

export interface PaneWorkspaceCallbacks {
  getNoteData: (tab: TabItem) => PaneNoteViewData
  getSnapshot: () => VaultSnapshot | null
  getExistingPaths: () => Set<string>
  getGraphFilter: () => { searchQuery: string; activeTag: string | null }
  onFocusLeaf: (leafId: string) => void
  onSelectTab: (leafId: string, tabId: string) => void
  onCloseTab: (leafId: string, tabId: string) => void
  onSetTabViewMode: (leafId: string, tabId: string, viewMode: PaneViewMode) => void
  onDropOnLeaf: (payload: DragPayload, targetLeafId: string, zone: DropZone) => void
  onSplitRatioChange: (splitId: string, ratio: number) => void
  onEditContent: (tab: TabItem, nextContent: string, sourceLeafId: string) => void
  onWikilinkClick: (target: string, heading: string | undefined, leafId: string) => void
  onTagClick: (tag: string) => void
  onGraphNodeSelect: (nodeId: string, unresolved: boolean | undefined, leafId: string) => void
  onSaveShortcut: () => void
  onNewNoteClick: () => void
  onOpenNewTab: (leafId: string) => void
  onNewTabCreateNote: (leafId: string, tabId: string) => void
  onNewTabOpenGraph: (leafId: string, tabId: string) => void
  onNewTabCreateBase: (leafId: string, tabId: string) => void
  onNewTabOpenNote: (leafId: string, tabId: string, notePath: string) => void
  getBaseData: (basePath: string) => { content: string; loading: boolean }
  onBaseConfigChange: (basePath: string, nextYaml: string) => void
  onBaseCreateNote: (leafId: string, folder: string) => void
}

const ICONS = {
  plus: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 3.2v9.6M3.2 8h9.6"/></svg>`,
  base: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M2 6h12M6.2 6v7.5"/></svg>`,
  file: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 2h5l3 3v9H4z"/><path d="M9 2v3h3"/></svg>`,
  graph: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="4" cy="4.5" r="1.8"/><circle cx="12" cy="4" r="1.8"/><circle cx="8.5" cy="12" r="1.8"/><path d="M5.6 5.2l4.8-.9M4.9 6.1l2.7 4.4M11.1 5.6l-1.9 4.8"/></svg>`,
  edit: `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 2.5l2 2L6 12H4v-2l7.5-7.5z"/></svg>`,
  eye: `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 8s2.5-4.2 6.5-4.2S14.5 8 14.5 8s-2.5 4.2-6.5 4.2S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="1.8"/></svg>`,
  close: `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>`,
  chevronRight: `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5L10.5 8 6 12.5"/></svg>`,
  chevronDown: `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 6L8 10.5 12.5 6"/></svg>`,
  zoomIn: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 3.5v9M3.5 8h9"/></svg>`,
  zoomOut: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3.5 8h9"/></svg>`,
  reset: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8a5 5 0 109.1-2.8"/><path d="M12.5 2.5v3h-3"/></svg>`,
  backlink: `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 9.5l3-3M5.5 6.5L4 8a2.5 2.5 0 003.5 3.5L9 10M10.5 9.5L12 8a2.5 2.5 0 00-3.5-3.5L7 6"/></svg>`,
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

interface MountedLeafRuntime {
  leafId: string
  tab: TabItem | null
  liveEditor?: LivePreviewEditor
  previewFmEl?: HTMLElement
  previewBodyEl?: HTMLElement
  graph?: ObsidianGraph
  graphResizeObserver?: ResizeObserver
  graphHudEl?: HTMLElement
  graphHoverEl?: HTMLElement
  dirtyDots: Map<string, HTMLElement>
}

let activeDragPayload: DragPayload | null = null

export function setExternalDragPayload(payload: DragPayload | null): void {
  activeDragPayload = payload
}

export class PaneWorkspace {
  private container: HTMLElement
  private callbacks: PaneWorkspaceCallbacks
  private layout: WorkspaceLayout | null = null
  private runtimes = new Map<string, MountedLeafRuntime>()
  private backlinksOpenByLeaf = new Map<string, boolean>()

  constructor(container: HTMLElement, callbacks: PaneWorkspaceCallbacks) {
    this.container = container
    this.callbacks = callbacks
  }

  public render(layout: WorkspaceLayout): void {
    this.layout = layout
    this.disposeAllRuntimes()
    this.container.innerHTML = ''
    const rootDom = this.buildNodeDom(layout.root, layout.activeLeafId)
    this.container.appendChild(rootDom)
  }

  /**
   * Sync content changes across panes showing the same note/document
   * without tearing down the DOM or losing cursor position in the source pane.
   */
  public syncTabContent(
    match: { kind: 'note'; notePath: string } | { kind: 'document' },
    sourceLeafId?: string
  ): void {
    const existingPaths = this.callbacks.getExistingPaths()
    for (const rt of this.runtimes.values()) {
      const tab = rt.tab
      if (!tab) continue
      const isMatch =
        match.kind === 'document'
          ? tab.kind === 'document'
          : tab.kind === 'note' && tab.notePath === match.notePath
      if (!isMatch) continue

      const data = this.callbacks.getNoteData(tab)
      const dot = rt.dirtyDots.get(tab.id)
      if (dot) dot.classList.toggle('obs-hidden', !data.dirty)

      if (rt.leafId === sourceLeafId && rt.liveEditor) {
        continue
      }

      if (rt.liveEditor) {
        rt.liveEditor.setContent(data.content, {
          preserveActiveBlock: true,
          existingPaths,
          readOnly: data.readOnly,
        })
      } else if (rt.previewFmEl && rt.previewBodyEl) {
        const rendered = renderObsidianMarkdown(data.content, { existingPaths })
        rt.previewFmEl.innerHTML = rendered.frontmatterHtml
        rt.previewBodyEl.innerHTML = rendered.bodyHtml
      }
    }
  }

  public syncDirtyIndicators(): void {
    if (!this.layout) return
    for (const leaf of listLeaves(this.layout.root)) {
      const rt = this.runtimes.get(leaf.id)
      if (!rt) continue
      for (const tab of leaf.tabs) {
        const dot = rt.dirtyDots.get(tab.id)
        if (!dot) continue
        const data = this.callbacks.getNoteData(tab)
        dot.classList.toggle('obs-hidden', !data.dirty)
      }
    }
  }

  public syncGraphs(): void {
    const snapshot = this.callbacks.getSnapshot()
    const filter = this.callbacks.getGraphFilter()
    for (const rt of this.runtimes.values()) {
      if (!rt.graph || !snapshot) continue
      const activeNote = this.findActiveNotePath()
      rt.graph.setData(snapshot.graph.nodes, snapshot.graph.edges, activeNote ?? undefined)
      rt.graph.setFilter(filter.searchQuery, filter.activeTag ?? undefined)
      rt.graph.resize()
      if (rt.graphHudEl) {
        this.updateGraphHud(rt.graphHudEl, snapshot, filter)
      }
    }
  }

  public resizeGraphs(): void {
    for (const rt of this.runtimes.values()) {
      rt.graph?.resize()
    }
  }

  public refreshGraphThemes(): void {
    for (const rt of this.runtimes.values()) {
      rt.graph?.refreshTheme()
    }
  }

  public focusActiveLeafEditor(): void {
    if (!this.layout) return
    const rt = this.runtimes.get(this.layout.activeLeafId)
    rt?.liveEditor?.focusBlock(0, 'end')
  }

  public destroy(): void {
    this.disposeAllRuntimes()
    this.container.innerHTML = ''
  }

  private findActiveNotePath(): string | null {
    if (!this.layout) return null
    for (const leaf of listLeaves(this.layout.root)) {
      const active = leaf.tabs.find((t) => t.id === leaf.activeTabId)
      if (active?.kind === 'note' && active.notePath) {
        return active.notePath
      }
    }
    return null
  }

  private disposeAllRuntimes(): void {
    for (const rt of this.runtimes.values()) {
      rt.liveEditor?.destroy()
      rt.graphResizeObserver?.disconnect()
      rt.graph?.destroy()
    }
    this.runtimes.clear()
  }

  private buildNodeDom(node: LayoutNode, activeLeafId: string): HTMLElement {
    if (node.kind === 'split') {
      return this.buildSplitDom(node, activeLeafId)
    }
    return this.buildLeafDom(node, activeLeafId)
  }

  private buildSplitDom(node: SplitNode, activeLeafId: string): HTMLElement {
    const container = document.createElement('div')
    container.className = `obs-split-container is-${node.direction}`
    container.dataset.splitId = node.id

    const firstWrap = document.createElement('div')
    firstWrap.className = 'obs-split-child'
    firstWrap.style.flex = `${node.ratio} 1 0%`
    firstWrap.appendChild(this.buildNodeDom(node.first, activeLeafId))

    const resizer = document.createElement('div')
    resizer.className = `obs-split-resizer is-${node.direction}`
    resizer.title = 'Drag to resize split'

    const secondWrap = document.createElement('div')
    secondWrap.className = 'obs-split-child'
    secondWrap.style.flex = `${1 - node.ratio} 1 0%`
    secondWrap.appendChild(this.buildNodeDom(node.second, activeLeafId))

    resizer.addEventListener('pointerdown', (ev) => {
      ev.preventDefault()
      resizer.setPointerCapture(ev.pointerId)
      resizer.classList.add('is-dragging')
      const rect = container.getBoundingClientRect()
      let latestRatio = node.ratio

      const onMove = (moveEv: PointerEvent) => {
        const raw =
          node.direction === 'horizontal'
            ? (moveEv.clientX - rect.left) / Math.max(rect.width, 1)
            : (moveEv.clientY - rect.top) / Math.max(rect.height, 1)
        latestRatio = Math.max(0.15, Math.min(0.85, raw))
        firstWrap.style.flex = `${latestRatio} 1 0%`
        secondWrap.style.flex = `${1 - latestRatio} 1 0%`
        this.resizeGraphs()
      }

      const onUp = () => {
        resizer.classList.remove('is-dragging')
        resizer.removeEventListener('pointermove', onMove)
        resizer.removeEventListener('pointerup', onUp)
        resizer.removeEventListener('pointercancel', onUp)
        this.callbacks.onSplitRatioChange(node.id, latestRatio)
      }

      resizer.addEventListener('pointermove', onMove)
      resizer.addEventListener('pointerup', onUp)
      resizer.addEventListener('pointercancel', onUp)
    })

    container.append(firstWrap, resizer, secondWrap)
    return container
  }

  private buildLeafDom(leaf: LeafNode, activeLeafId: string): HTMLElement {
    const pane = document.createElement('section')
    pane.className = `obs-pane${leaf.id === activeLeafId ? ' is-active' : ''}`
    pane.dataset.leafId = leaf.id

    pane.addEventListener('mousedown', () => {
      if (this.layout && this.layout.activeLeafId !== leaf.id) {
        this.callbacks.onFocusLeaf(leaf.id)
      }
    })

    const activeTab = leaf.tabs.find((t) => t.id === leaf.activeTabId) ?? leaf.tabs[0] ?? null
    const rt: MountedLeafRuntime = {
      leafId: leaf.id,
      tab: activeTab,
      dirtyDots: new Map(),
    }
    this.runtimes.set(leaf.id, rt)

    // --- Tab Bar ---
    const tabbar = document.createElement('div')
    tabbar.className = 'obs-pane-tabbar'

    const tabsScroll = document.createElement('div')
    tabsScroll.className = 'obs-pane-tabs'

    for (const tab of leaf.tabs) {
      const tabEl = document.createElement('div')
      tabEl.className = `obs-pane-tab${activeTab?.id === tab.id ? ' is-active' : ''}`
      tabEl.draggable = true
      tabEl.title = tab.notePath ?? tab.title

      const iconHtml =
        tab.kind === 'graph'
          ? ICONS.graph
          : tab.kind === 'base'
            ? ICONS.base
            : tab.kind === 'new-tab'
              ? ICONS.plus
              : ICONS.file
      const data =
        tab.kind === 'note' || tab.kind === 'document' ? this.callbacks.getNoteData(tab) : null

      const iconSpan = document.createElement('span')
      iconSpan.className = 'obs-pane-tab-icon'
      iconSpan.innerHTML = iconHtml

      const titleSpan = document.createElement('span')
      titleSpan.className = 'obs-pane-tab-title'
      titleSpan.textContent = tab.title

      const dirtyDot = document.createElement('span')
      dirtyDot.className = `obs-pane-tab-dirty${data?.dirty ? '' : ' obs-hidden'}`
      dirtyDot.title = 'Unsaved changes'
      rt.dirtyDots.set(tab.id, dirtyDot)

      const closeBtn = document.createElement('button')
      closeBtn.type = 'button'
      closeBtn.className = 'obs-pane-tab-close'
      closeBtn.title = 'Close tab'
      closeBtn.innerHTML = ICONS.close
      closeBtn.addEventListener('click', (ev) => {
        ev.stopPropagation()
        this.callbacks.onCloseTab(leaf.id, tab.id)
      })

      tabEl.append(iconSpan, titleSpan, dirtyDot, closeBtn)

      tabEl.addEventListener('click', () => {
        this.callbacks.onSelectTab(leaf.id, tab.id)
      })

      tabEl.addEventListener('dragstart', (ev) => {
        const payload: DragPayload = { kind: 'tab', leafId: leaf.id, tabId: tab.id }
        activeDragPayload = payload
        tabEl.classList.add('is-dragging')
        if (ev.dataTransfer) {
          ev.dataTransfer.effectAllowed = 'move'
          ev.dataTransfer.setData('text/plain', JSON.stringify(payload))
        }
      })

      tabEl.addEventListener('dragend', () => {
        tabEl.classList.remove('is-dragging')
        activeDragPayload = null
        this.clearAllDropOverlays()
      })

      tabsScroll.appendChild(tabEl)
    }

    const quickNewBtn = document.createElement('button')
    quickNewBtn.type = 'button'
    quickNewBtn.className = 'obs-pane-new-tab-btn'
    quickNewBtn.title = 'New Tab'
    quickNewBtn.innerHTML = ICONS.plus
    quickNewBtn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      this.callbacks.onOpenNewTab(leaf.id)
    })
    tabsScroll.appendChild(quickNewBtn)

    const tabActions = document.createElement('div')
    tabActions.className = 'obs-pane-actions'

    if (activeTab && (activeTab.kind === 'note' || activeTab.kind === 'document')) {
      const modeSwitch = document.createElement('div')
      modeSwitch.className = 'obs-pane-mode-switch'

      const editBtn = document.createElement('button')
      editBtn.type = 'button'
      editBtn.className = `obs-pane-mode-btn${activeTab.viewMode === 'edit' ? ' is-active' : ''}`
      editBtn.title = 'Live Preview Edit mode'
      editBtn.innerHTML = `${ICONS.edit}<span>Edit</span>`
      editBtn.addEventListener('click', (ev) => {
        ev.stopPropagation()
        this.callbacks.onSetTabViewMode(leaf.id, activeTab.id, 'edit')
      })

      const previewBtn = document.createElement('button')
      previewBtn.type = 'button'
      previewBtn.className = `obs-pane-mode-btn${activeTab.viewMode === 'preview' ? ' is-active' : ''}`
      previewBtn.title = 'Reading Preview mode'
      previewBtn.innerHTML = `${ICONS.eye}<span>Preview</span>`
      previewBtn.addEventListener('click', (ev) => {
        ev.stopPropagation()
        this.callbacks.onSetTabViewMode(leaf.id, activeTab.id, 'preview')
      })

      modeSwitch.append(editBtn, previewBtn)
      tabActions.appendChild(modeSwitch)
    }

    tabbar.append(tabsScroll, tabActions)

    // --- Pane Body ---
    const body = document.createElement('div')
    body.className = 'obs-pane-body'

    if (!activeTab) {
      const empty = document.createElement('div')
      empty.className = 'obs-pane-empty'
      empty.innerHTML = `<p>No note open in this pane.</p><p class="obs-pane-empty-hint">Select a note from the sidebar or drag any note here to open or split.</p>`
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'obs-btn obs-btn-accent'
      btn.textContent = 'New Note'
      btn.addEventListener('click', () => this.callbacks.onNewNoteClick())
      empty.appendChild(btn)
      body.appendChild(empty)
    } else if (activeTab.kind === 'graph') {
      this.mountGraphInPane(body, rt, leaf.id)
    } else if (activeTab.kind === 'new-tab') {
      this.mountNewTabLauncher(body, leaf.id, activeTab.id)
    } else if (activeTab.kind === 'base') {
      this.mountBaseInPane(body, leaf.id, activeTab)
    } else {
      this.mountNoteInPane(body, rt, leaf.id, activeTab)
    }

    // --- Drag-and-Drop Overlay ---
    const dropOverlay = document.createElement('div')
    dropOverlay.className = 'obs-pane-drop-overlay obs-hidden'
    const dropHighlight = document.createElement('div')
    dropHighlight.className = 'obs-drop-highlight'
    dropOverlay.appendChild(dropHighlight)

    const resolvePayload = (ev: DragEvent): DragPayload | null => {
      if (activeDragPayload) return activeDragPayload
      const raw = ev.dataTransfer?.getData('text/plain')
      if (!raw) return null
      try {
        const parsed = JSON.parse(raw) as DragPayload
        if (
          parsed &&
          (parsed.kind === 'tab' ||
            parsed.kind === 'note' ||
            parsed.kind === 'base' ||
            parsed.kind === 'document')
        ) {
          return parsed
        }
      } catch {
        // ignore non-JSON drags
      }
      return null
    }

    pane.addEventListener('dragover', (ev) => {
      const payload = resolvePayload(ev)
      if (!payload) return
      ev.preventDefault()
      if (ev.dataTransfer) {
        ev.dataTransfer.dropEffect = payload.kind === 'tab' ? 'move' : 'copy'
      }
      const zone = computeDropZone(pane.getBoundingClientRect(), ev.clientX, ev.clientY)
      dropOverlay.classList.remove('obs-hidden')
      dropHighlight.dataset.zone = zone
    })

    pane.addEventListener('dragleave', (ev) => {
      const related = ev.relatedTarget as Node | null
      if (related && pane.contains(related)) return
      dropOverlay.classList.add('obs-hidden')
      delete dropHighlight.dataset.zone
    })

    pane.addEventListener('drop', (ev) => {
      const payload = resolvePayload(ev)
      dropOverlay.classList.add('obs-hidden')
      delete dropHighlight.dataset.zone
      if (!payload) return
      ev.preventDefault()
      ev.stopPropagation()
      const zone = computeDropZone(pane.getBoundingClientRect(), ev.clientX, ev.clientY)
      activeDragPayload = null
      this.clearAllDropOverlays()
      this.callbacks.onDropOnLeaf(payload, leaf.id, zone)
    })

    pane.append(tabbar, body, dropOverlay)
    return pane
  }

  private mountNewTabLauncher(body: HTMLElement, leafId: string, tabId: string): void {
    const screen = document.createElement('div')
    screen.className = 'obs-new-tab-screen'

    const card = document.createElement('div')
    card.className = 'obs-new-tab-card'

    const heading = document.createElement('h2')
    heading.className = 'obs-new-tab-title'
    heading.textContent = 'New Tab'

    const actions = document.createElement('div')
    actions.className = 'obs-new-tab-actions'

    const makeAction = (
      iconHtml: string,
      title: string,
      desc: string,
      onClick: () => void
    ) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'obs-new-tab-action'
      btn.innerHTML = `
        <span class="obs-new-tab-action-icon">${iconHtml}</span>
        <span class="obs-new-tab-action-text">
          <span class="obs-new-tab-action-title">${escapeHtml(title)}</span>
          <span class="obs-new-tab-action-desc">${escapeHtml(desc)}</span>
        </span>
      `
      btn.addEventListener('click', onClick)
      actions.appendChild(btn)
    }

    makeAction(
      ICONS.file,
      'New Markdown Note',
      'Create a blank .md note in the selected folder (or vault root)',
      () => this.callbacks.onNewTabCreateNote(leafId, tabId)
    )
    makeAction(
      ICONS.graph,
      'Open Graph View',
      'Explore your vault notes and wikilink connections interactively',
      () => this.callbacks.onNewTabOpenGraph(leafId, tabId)
    )
    makeAction(
      ICONS.base,
      'New Base (.base)',
      'Create a sortable, filterable table view over your vault notes',
      () => this.callbacks.onNewTabCreateBase(leafId, tabId)
    )

    card.append(heading, actions)

    const snapshot = this.callbacks.getSnapshot()
    const recent = [...(snapshot?.notes ?? [])]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 5)
    if (recent.length > 0) {
      const recentWrap = document.createElement('div')
      recentWrap.className = 'obs-new-tab-recent'
      const recentLabel = document.createElement('div')
      recentLabel.className = 'obs-new-tab-recent-label'
      recentLabel.textContent = 'Recent Notes'
      recentWrap.appendChild(recentLabel)

      for (const note of recent) {
        const row = document.createElement('button')
        row.type = 'button'
        row.className = 'obs-new-tab-recent-item'
        row.innerHTML = `${ICONS.file}<span class="obs-new-tab-recent-title">${escapeHtml(note.title)}</span>${note.folder ? `<span class="obs-new-tab-recent-folder">${escapeHtml(note.folder)}</span>` : ''}`
        row.addEventListener('click', () => {
          this.callbacks.onNewTabOpenNote(leafId, tabId, note.path)
        })
        recentWrap.appendChild(row)
      }
      card.appendChild(recentWrap)
    }

    screen.appendChild(card)
    body.appendChild(screen)
  }

  private mountBaseInPane(body: HTMLElement, leafId: string, tab: TabItem): void {
    const basePath = tab.notePath ?? ''
    const data = this.callbacks.getBaseData(basePath)
    if (data.loading) {
      const loadingEl = document.createElement('div')
      loadingEl.className = 'obs-pane-empty'
      loadingEl.textContent = 'Loading Base…'
      body.appendChild(loadingEl)
      return
    }

    const host = document.createElement('div')
    host.className = 'obs-base-host'
    body.appendChild(host)

    mountBaseView(host, tab.title, data.content, this.callbacks.getSnapshot(), {
      onConfigChange: (nextYaml) => {
        this.callbacks.onBaseConfigChange(basePath, nextYaml)
      },
      onOpenNote: (notePath) => {
        this.callbacks.onWikilinkClick(notePath, undefined, leafId)
      },
      onCreateNoteInFolder: (folder) => {
        this.callbacks.onBaseCreateNote(leafId, folder)
      },
    })
  }

  private clearAllDropOverlays(): void {
    const overlays = this.container.querySelectorAll<HTMLElement>('.obs-pane-drop-overlay')
    for (const el of overlays) {
      el.classList.add('obs-hidden')
    }
  }

  private mountNoteInPane(
    body: HTMLElement,
    rt: MountedLeafRuntime,
    leafId: string,
    tab: TabItem
  ): void {
    const data = this.callbacks.getNoteData(tab)
    const existingPaths = this.callbacks.getExistingPaths()

    const scrollArea = document.createElement('div')
    scrollArea.className = 'obs-pane-scroll'

    if (data.loading) {
      const loadingEl = document.createElement('div')
      loadingEl.className = 'obs-pane-empty'
      loadingEl.textContent = 'Loading note…'
      scrollArea.appendChild(loadingEl)
      body.appendChild(scrollArea)
      return
    }

    const inner = document.createElement('div')
    inner.className = 'obs-preview-inner'

    if (tab.viewMode === 'edit') {
      const liveHost = document.createElement('div')
      liveHost.className = 'obs-live-host'
      inner.appendChild(liveHost)
      scrollArea.appendChild(inner)

      const editor = new LivePreviewEditor(
        liveHost,
        {
          onChange: (nextContent) => {
            this.callbacks.onEditContent(tab, nextContent, leafId)
          },
          onWikilinkClick: (target, heading) => {
            this.callbacks.onWikilinkClick(target, heading, leafId)
          },
          onTagClick: (tag) => {
            this.callbacks.onTagClick(tag)
          },
          onSaveShortcut: () => {
            this.callbacks.onSaveShortcut()
          },
          getAutocompleteData: () => {
            const snap = this.callbacks.getSnapshot()
            return {
              notes: (snap?.notes ?? []).map((n) => ({
                title: n.title,
                path: n.path,
                folder: n.folder,
              })),
              tags: (snap?.tags ?? []).map((t) => t.tag),
            }
          },
        },
        {
          existingPaths,
          readOnly: data.readOnly,
        }
      )
      editor.setContent(data.content, { existingPaths, readOnly: data.readOnly })
      rt.liveEditor = editor
    } else {
      const fmWrap = document.createElement('div')
      fmWrap.className = 'obs-frontmatter-wrap'
      const mdBody = document.createElement('div')
      mdBody.className = 'obs-markdown'
      const rendered = renderObsidianMarkdown(data.content, { existingPaths })
      fmWrap.innerHTML = rendered.frontmatterHtml
      mdBody.innerHTML = rendered.bodyHtml

      inner.addEventListener('click', (ev) => {
        const target = ev.target as HTMLElement | null
        if (!target) return
        if (target instanceof HTMLInputElement && target.type === 'checkbox') {
          if (data.readOnly) {
            ev.preventDefault()
            return
          }
          const idx = Number.parseInt(target.dataset.checkboxIndex ?? '-1', 10)
          if (!Number.isNaN(idx) && idx >= 0) {
            const currentData = this.callbacks.getNoteData(tab)
            const next = toggleCheckboxInSource(currentData.content, idx)
            this.callbacks.onEditContent(tab, next, leafId)
            const nextRendered = renderObsidianMarkdown(next, {
              existingPaths: this.callbacks.getExistingPaths(),
            })
            fmWrap.innerHTML = nextRendered.frontmatterHtml
            mdBody.innerHTML = nextRendered.bodyHtml
          }
          return
        }
        const wiki = target.closest<HTMLElement>('.os-wikilink')
        if (wiki) {
          ev.preventDefault()
          const linkTarget = wiki.dataset.wikilink
          if (linkTarget) {
            this.callbacks.onWikilinkClick(linkTarget, wiki.dataset.heading || undefined, leafId)
          }
          return
        }
        const tagEl = target.closest<HTMLElement>('.os-tag')
        if (tagEl) {
          ev.preventDefault()
          const tag = tagEl.dataset.tag
          if (tag) this.callbacks.onTagClick(tag)
        }
      })

      inner.append(fmWrap, mdBody)
      scrollArea.appendChild(inner)
      rt.previewFmEl = fmWrap
      rt.previewBodyEl = mdBody
    }

    body.appendChild(scrollArea)
  }

  private mountGraphInPane(
    body: HTMLElement,
    rt: MountedLeafRuntime,
    leafId: string
  ): void {
    const stage = document.createElement('div')
    stage.className = 'obs-graph-stage obs-pane-graph-stage'

    const canvas = document.createElement('canvas')
    canvas.className = 'obs-graph-canvas'

    const hud = document.createElement('div')
    hud.className = 'obs-graph-hud-top-left'

    const controls = document.createElement('div')
    controls.className = 'obs-graph-controls'
    const zoomIn = document.createElement('button')
    zoomIn.type = 'button'
    zoomIn.className = 'obs-btn obs-btn-ghost obs-btn-icon'
    zoomIn.title = 'Zoom in'
    zoomIn.innerHTML = ICONS.zoomIn
    const zoomOut = document.createElement('button')
    zoomOut.type = 'button'
    zoomOut.className = 'obs-btn obs-btn-ghost obs-btn-icon'
    zoomOut.title = 'Zoom out'
    zoomOut.innerHTML = ICONS.zoomOut
    const zoomReset = document.createElement('button')
    zoomReset.type = 'button'
    zoomReset.className = 'obs-btn obs-btn-ghost obs-btn-icon'
    zoomReset.title = 'Reset graph view'
    zoomReset.innerHTML = ICONS.reset
    controls.append(zoomIn, zoomOut, zoomReset)

    const hoverCard = document.createElement('div')
    hoverCard.className = 'obs-graph-hover obs-hidden'

    stage.append(canvas, hud, controls, hoverCard)
    body.appendChild(stage)

    const graph = new ObsidianGraph(canvas, {
      onSelectNode: (nodeId, unresolved) => {
        this.callbacks.onGraphNodeSelect(nodeId, unresolved, leafId)
      },
      onHoverNode: (node: GraphNode | null) => {
        if (!node) {
          hoverCard.classList.add('obs-hidden')
          return
        }
        const tagsHtml = node.tags.length
          ? `<div class="obs-graph-hover-tags">${node.tags.map((t) => `<span class="os-tag">#${escapeHtml(t)}</span>`).join('')}</div>`
          : ''
        hoverCard.innerHTML = `
          <div class="obs-graph-hover-title">${escapeHtml(node.label)}${node.unresolved ? ' <span class="obs-pill-muted">unresolved</span>' : ''}</div>
          <div class="obs-graph-hover-meta">${escapeHtml(node.id)} · ${node.degree} link${node.degree === 1 ? '' : 's'}</div>
          ${tagsHtml}
        `
        hoverCard.classList.remove('obs-hidden')
      },
    })

    zoomIn.addEventListener('click', () => graph.zoomIn())
    zoomOut.addEventListener('click', () => graph.zoomOut())
    zoomReset.addEventListener('click', () => graph.resetView())

    const ro = new ResizeObserver(() => graph.resize())
    ro.observe(stage)

    rt.graph = graph
    rt.graphResizeObserver = ro
    rt.graphHudEl = hud
    rt.graphHoverEl = hoverCard

    const snapshot = this.callbacks.getSnapshot()
    const filter = this.callbacks.getGraphFilter()
    if (snapshot) {
      graph.setData(snapshot.graph.nodes, snapshot.graph.edges, this.findActiveNotePath() ?? undefined)
      graph.setFilter(filter.searchQuery, filter.activeTag ?? undefined)
      this.updateGraphHud(hud, snapshot, filter)
    }
    window.requestAnimationFrame(() => graph.resize())
  }

  private updateGraphHud(
    hud: HTMLElement,
    snapshot: VaultSnapshot,
    filter: { searchQuery: string; activeTag: string | null }
  ): void {
    const parts: string[] = [
      `${snapshot.graph.nodes.length} nodes`,
      `${snapshot.graph.edges.length} links`,
    ]
    if (filter.activeTag) parts.push(`#${filter.activeTag}`)
    if (filter.searchQuery.trim()) parts.push(`"${filter.searchQuery.trim()}"`)
    hud.textContent = parts.join(' · ')
  }
}
