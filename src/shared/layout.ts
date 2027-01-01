export type DropZone = 'center' | 'left' | 'right' | 'top' | 'bottom'
export type PaneViewMode = 'edit' | 'preview'
export type TabKind = 'note' | 'graph' | 'document' | 'new-tab' | 'base'

export interface TabItem {
  id: string
  kind: TabKind
  notePath?: string
  title: string
  viewMode: PaneViewMode
}

export interface LeafNode {
  kind: 'leaf'
  id: string
  tabs: TabItem[]
  activeTabId: string | null
}

export interface SplitNode {
  kind: 'split'
  id: string
  direction: 'horizontal' | 'vertical'
  ratio: number
  first: LayoutNode
  second: LayoutNode
}

export type LayoutNode = LeafNode | SplitNode

export interface WorkspaceLayout {
  root: LayoutNode
  activeLeafId: string
}

let nextIdSeq = 1

function genId(prefix: 'leaf' | 'split' | 'tab'): string {
  return `${prefix}-${nextIdSeq++}`
}

function sameTabIdentity(a: Pick<TabItem, 'kind' | 'notePath'>, b: Pick<TabItem, 'kind' | 'notePath'>): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'new-tab') return false
  if (a.kind === 'note' || a.kind === 'base') {
    return (a.notePath ?? '').toLowerCase() === (b.notePath ?? '').toLowerCase()
  }
  return true
}

export function createInitialLayout(initialTab?: Omit<TabItem, 'id'>): WorkspaceLayout {
  const leafId = genId('leaf')
  if (!initialTab) {
    return {
      root: { kind: 'leaf', id: leafId, tabs: [], activeTabId: null },
      activeLeafId: leafId,
    }
  }
  const tab: TabItem = { ...initialTab, id: genId('tab') }
  return {
    root: { kind: 'leaf', id: leafId, tabs: [tab], activeTabId: tab.id },
    activeLeafId: leafId,
  }
}

export function findLeaf(root: LayoutNode, leafId: string): LeafNode | null {
  if (root.kind === 'leaf') {
    return root.id === leafId ? root : null
  }
  return findLeaf(root.first, leafId) ?? findLeaf(root.second, leafId)
}

export function listLeaves(root: LayoutNode): LeafNode[] {
  if (root.kind === 'leaf') return [root]
  return [...listLeaves(root.first), ...listLeaves(root.second)]
}

function mapLeaves(node: LayoutNode, fn: (leaf: LeafNode) => LeafNode): LayoutNode {
  if (node.kind === 'leaf') return fn(node)
  const first = mapLeaves(node.first, fn)
  const second = mapLeaves(node.second, fn)
  if (first === node.first && second === node.second) return node
  return { ...node, first, second }
}

function replaceLeaf(node: LayoutNode, targetLeafId: string, replacement: LayoutNode): LayoutNode {
  if (node.kind === 'leaf') {
    return node.id === targetLeafId ? replacement : node
  }
  const first = replaceLeaf(node.first, targetLeafId, replacement)
  const second = replaceLeaf(node.second, targetLeafId, replacement)
  if (first === node.first && second === node.second) return node
  return { ...node, first, second }
}

function pruneEmptyLeaves(node: LayoutNode): LayoutNode | null {
  if (node.kind === 'leaf') {
    return node.tabs.length > 0 ? node : null
  }
  const first = pruneEmptyLeaves(node.first)
  const second = pruneEmptyLeaves(node.second)
  if (!first && !second) return null
  if (!first) return second
  if (!second) return first
  if (first === node.first && second === node.second) return node
  return { ...node, first, second }
}

function ensureValidActiveLeaf(root: LayoutNode, preferredLeafId: string): string {
  if (findLeaf(root, preferredLeafId)) return preferredLeafId
  return listLeaves(root)[0].id
}

export function openTabInLeaf(
  layout: WorkspaceLayout,
  leafId: string,
  tabInput: Omit<TabItem, 'id'>
): WorkspaceLayout {
  const target = findLeaf(layout.root, leafId)
  const resolvedLeafId = target ? leafId : listLeaves(layout.root)[0].id

  const nextRoot = mapLeaves(layout.root, (leaf) => {
    if (leaf.id !== resolvedLeafId) return leaf
    const existing = leaf.tabs.find((t) => sameTabIdentity(t, tabInput))
    if (existing) {
      const updatedTabs = leaf.tabs.map((t) =>
        t.id === existing.id ? { ...t, title: tabInput.title } : t
      )
      return { ...leaf, tabs: updatedTabs, activeTabId: existing.id }
    }
    const created: TabItem = { ...tabInput, id: genId('tab') }
    return {
      ...leaf,
      tabs: [...leaf.tabs, created],
      activeTabId: created.id,
    }
  })

  return { root: nextRoot, activeLeafId: resolvedLeafId }
}

export function setActiveTab(
  layout: WorkspaceLayout,
  leafId: string,
  tabId: string
): WorkspaceLayout {
  const target = findLeaf(layout.root, leafId)
  if (!target || !target.tabs.some((t) => t.id === tabId)) return layout

  const nextRoot = mapLeaves(layout.root, (leaf) =>
    leaf.id === leafId ? { ...leaf, activeTabId: tabId } : leaf
  )
  return { root: nextRoot, activeLeafId: leafId }
}

export function setTabViewMode(
  layout: WorkspaceLayout,
  leafId: string,
  tabId: string,
  viewMode: PaneViewMode
): WorkspaceLayout {
  const nextRoot = mapLeaves(layout.root, (leaf) => {
    if (leaf.id !== leafId) return leaf
    return {
      ...leaf,
      tabs: leaf.tabs.map((t) => (t.id === tabId ? { ...t, viewMode } : t)),
    }
  })
  return { ...layout, root: nextRoot }
}

export function closeTab(
  layout: WorkspaceLayout,
  leafId: string,
  tabId: string
): WorkspaceLayout {
  const target = findLeaf(layout.root, leafId)
  if (!target) return layout
  const idx = target.tabs.findIndex((t) => t.id === tabId)
  if (idx < 0) return layout

  const remaining = target.tabs.filter((t) => t.id !== tabId)
  const nextActiveTabId =
    target.activeTabId === tabId
      ? remaining[Math.min(idx, remaining.length - 1)]?.id ?? null
      : target.activeTabId

  const updatedRoot = mapLeaves(layout.root, (leaf) =>
    leaf.id === leafId ? { ...leaf, tabs: remaining, activeTabId: nextActiveTabId } : leaf
  )

  if (remaining.length === 0 && listLeaves(updatedRoot).length > 1) {
    const pruned = pruneEmptyLeaves(updatedRoot)
    if (pruned) {
      return {
        root: pruned,
        activeLeafId: ensureValidActiveLeaf(pruned, layout.activeLeafId),
      }
    }
  }

  return {
    root: updatedRoot,
    activeLeafId: ensureValidActiveLeaf(updatedRoot, layout.activeLeafId),
  }
}

export function moveOrSplitTab(
  layout: WorkspaceLayout,
  source: { leafId: string; tabId: string } | { newTab: Omit<TabItem, 'id'> },
  targetLeafId: string,
  zone: DropZone
): WorkspaceLayout {
  const targetLeaf = findLeaf(layout.root, targetLeafId)
  if (!targetLeaf) return layout

  let movingTab: TabItem
  let rootAfterDetach: LayoutNode = layout.root

  if ('newTab' in source) {
    movingTab = { ...source.newTab, id: genId('tab') }
  } else {
    const sourceLeaf = findLeaf(layout.root, source.leafId)
    if (!sourceLeaf) return layout
    const found = sourceLeaf.tabs.find((t) => t.id === source.tabId)
    if (!found) return layout

    // No-op if dragging the sole tab of a leaf onto its own leaf
    if (source.leafId === targetLeafId && sourceLeaf.tabs.length <= 1) {
      return layout
    }
    // No-op if dropping onto center of same leaf (just activate it)
    if (source.leafId === targetLeafId && zone === 'center') {
      return setActiveTab(layout, targetLeafId, found.id)
    }

    movingTab = found
    const srcIdx = sourceLeaf.tabs.findIndex((t) => t.id === found.id)
    const remaining = sourceLeaf.tabs.filter((t) => t.id !== found.id)
    const nextSrcActive =
      sourceLeaf.activeTabId === found.id
        ? remaining[Math.min(srcIdx, remaining.length - 1)]?.id ?? null
        : sourceLeaf.activeTabId

    rootAfterDetach = mapLeaves(layout.root, (leaf) =>
      leaf.id === source.leafId
        ? { ...leaf, tabs: remaining, activeTabId: nextSrcActive }
        : leaf
    )
  }

  let nextRoot: LayoutNode
  let nextActiveLeafId: string

  if (zone === 'center') {
    nextRoot = mapLeaves(rootAfterDetach, (leaf) => {
      if (leaf.id !== targetLeafId) return leaf
      const existing = leaf.tabs.find((t) => sameTabIdentity(t, movingTab))
      if (existing) {
        return {
          ...leaf,
          tabs: leaf.tabs.map((t) =>
            t.id === existing.id ? { ...t, title: movingTab.title } : t
          ),
          activeTabId: existing.id,
        }
      }
      return {
        ...leaf,
        tabs: [...leaf.tabs, movingTab],
        activeTabId: movingTab.id,
      }
    })
    nextActiveLeafId = targetLeafId
  } else {
    const freshLeaf: LeafNode = {
      kind: 'leaf',
      id: genId('leaf'),
      tabs: [movingTab],
      activeTabId: movingTab.id,
    }
    const direction: 'horizontal' | 'vertical' =
      zone === 'left' || zone === 'right' ? 'horizontal' : 'vertical'
    const currentTarget = findLeaf(rootAfterDetach, targetLeafId)!
    const splitNode: SplitNode = {
      kind: 'split',
      id: genId('split'),
      direction,
      ratio: 0.5,
      first: zone === 'left' || zone === 'top' ? freshLeaf : currentTarget,
      second: zone === 'left' || zone === 'top' ? currentTarget : freshLeaf,
    }
    nextRoot = replaceLeaf(rootAfterDetach, targetLeafId, splitNode)
    nextActiveLeafId = freshLeaf.id
  }

  const pruned = pruneEmptyLeaves(nextRoot) ?? nextRoot
  return {
    root: pruned,
    activeLeafId: ensureValidActiveLeaf(pruned, nextActiveLeafId),
  }
}

export function setSplitRatio(
  layout: WorkspaceLayout,
  splitId: string,
  ratio: number
): WorkspaceLayout {
  const clamped = Math.max(0.15, Math.min(0.85, ratio))
  function update(node: LayoutNode): LayoutNode {
    if (node.kind === 'leaf') return node
    if (node.id === splitId) {
      return { ...node, ratio: clamped }
    }
    const first = update(node.first)
    const second = update(node.second)
    if (first === node.first && second === node.second) return node
    return { ...node, first, second }
  }
  return { ...layout, root: update(layout.root) }
}

export function computeDropZone(
  rect: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number
): DropZone {
  if (rect.width <= 0 || rect.height <= 0) return 'center'
  const relX = (clientX - rect.left) / rect.width
  const relY = (clientY - rect.top) / rect.height

  const edge = 0.25
  const distLeft = relX
  const distRight = 1 - relX
  const distTop = relY
  const distBottom = 1 - relY

  const minEdge = Math.min(distLeft, distRight, distTop, distBottom)
  if (minEdge >= edge) return 'center'

  if (minEdge === distLeft) return 'left'
  if (minEdge === distRight) return 'right'
  if (minEdge === distTop) return 'top'
  return 'bottom'
}

export function nextUntitledNotePath(existingPaths: string[], folder: string): string {
  return nextUntitledFilePath(existingPaths, folder, 'Untitled', '.md')
}

export function nextUntitledBasePath(existingPaths: string[], folder: string): string {
  return nextUntitledFilePath(existingPaths, folder, 'Untitled', '.base')
}

function nextUntitledFilePath(
  existingPaths: string[],
  folder: string,
  stem: string,
  ext: string
): string {
  const cleanFolder = folder.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  const existing = new Set(existingPaths.map((p) => p.replace(/\\/g, '/').toLowerCase()))

  const makePath = (name: string) => (cleanFolder ? `${cleanFolder}/${name}` : name)

  const first = makePath(`${stem}${ext}`)
  if (!existing.has(first.toLowerCase())) return first

  let n = 1
  while (n < 10000) {
    const candidate = makePath(`${stem} ${n}${ext}`)
    if (!existing.has(candidate.toLowerCase())) return candidate
    n++
  }
  return makePath(`${stem} ${Date.now()}${ext}`)
}

export function replaceTabInLeaf(
  layout: WorkspaceLayout,
  leafId: string,
  tabId: string,
  nextTab: Omit<TabItem, 'id'>
): WorkspaceLayout {
  const nextRoot = mapLeaves(layout.root, (leaf) => {
    if (leaf.id !== leafId) return leaf
    const hasTarget = leaf.tabs.some((t) => t.id === tabId)
    if (!hasTarget) return leaf
    return {
      ...leaf,
      tabs: leaf.tabs.map((t) => (t.id === tabId ? { ...nextTab, id: tabId } : t)),
      activeTabId: tabId,
    }
  })
  return { root: nextRoot, activeLeafId: leafId }
}

export function openGraphOnRight(layout: WorkspaceLayout): WorkspaceLayout {
  for (const leaf of listLeaves(layout.root)) {
    const existing = leaf.tabs.find((t) => t.kind === 'graph')
    if (existing) {
      return setActiveTab(layout, leaf.id, existing.id)
    }
  }

  const graphTab: TabItem = {
    id: genId('tab'),
    kind: 'graph',
    title: 'Graph View',
    viewMode: 'preview',
  }
  const graphLeaf: LeafNode = {
    kind: 'leaf',
    id: genId('leaf'),
    tabs: [graphTab],
    activeTabId: graphTab.id,
  }
  const splitNode: SplitNode = {
    kind: 'split',
    id: genId('split'),
    direction: 'horizontal',
    ratio: 0.65,
    first: layout.root,
    second: graphLeaf,
  }
  return {
    root: splitNode,
    activeLeafId: graphLeaf.id,
  }
}

export const NARROW_VIEWPORT_BREAKPOINT = 960
export const SINGLE_SIDEBAR_BREAKPOINT = 720

export interface ResponsiveSidebarState {
  leftCollapsed: boolean
  rightCollapsed: boolean
  isNarrow: boolean
  widePreference: {
    leftCollapsed: boolean
    rightCollapsed: boolean
  }
}

export function createResponsiveSidebarState(
  initialWidth: number,
  breakpoint: number = NARROW_VIEWPORT_BREAKPOINT
): ResponsiveSidebarState {
  const isNarrow = Number.isFinite(initialWidth) && initialWidth > 0 && initialWidth < breakpoint
  return {
    leftCollapsed: isNarrow,
    rightCollapsed: isNarrow,
    isNarrow,
    widePreference: {
      leftCollapsed: false,
      rightCollapsed: false,
    },
  }
}

export function applyViewportWidth(
  prev: ResponsiveSidebarState,
  width: number,
  breakpoint: number = NARROW_VIEWPORT_BREAKPOINT
): { next: ResponsiveSidebarState; changed: boolean } {
  if (!Number.isFinite(width) || width <= 0) {
    return { next: prev, changed: false }
  }

  const nextNarrow = width < breakpoint
  if (nextNarrow === prev.isNarrow) {
    return { next: prev, changed: false }
  }

  if (nextNarrow) {
    return {
      next: {
        leftCollapsed: true,
        rightCollapsed: true,
        isNarrow: true,
        widePreference: {
          leftCollapsed: prev.leftCollapsed,
          rightCollapsed: prev.rightCollapsed,
        },
      },
      changed: true,
    }
  }

  return {
    next: {
      leftCollapsed: prev.widePreference.leftCollapsed,
      rightCollapsed: prev.widePreference.rightCollapsed,
      isNarrow: false,
      widePreference: prev.widePreference,
    },
    changed: true,
  }
}

export function setSidebarCollapsed(
  prev: ResponsiveSidebarState,
  side: 'left' | 'right',
  collapsed: boolean,
  currentWidth?: number
): ResponsiveSidebarState {
  let leftCollapsed = side === 'left' ? collapsed : prev.leftCollapsed
  let rightCollapsed = side === 'right' ? collapsed : prev.rightCollapsed

  const enforceSingleSidebar =
    prev.isNarrow &&
    !collapsed &&
    typeof currentWidth === 'number' &&
    Number.isFinite(currentWidth) &&
    currentWidth > 0 &&
    currentWidth < SINGLE_SIDEBAR_BREAKPOINT

  if (enforceSingleSidebar) {
    if (side === 'left') {
      rightCollapsed = true
    } else {
      leftCollapsed = true
    }
  }

  return {
    ...prev,
    leftCollapsed,
    rightCollapsed,
    widePreference: prev.isNarrow
      ? prev.widePreference
      : {
          leftCollapsed,
          rightCollapsed,
        },
  }
}
