import { assert, test } from 'orca/testing'
import {
  applyViewportWidth,
  closeTab,
  computeDropZone,
  createInitialLayout,
  createResponsiveSidebarState,
  findLeaf,
  listLeaves,
  moveOrSplitTab,
  NARROW_VIEWPORT_BREAKPOINT,
  nextUntitledBasePath,
  nextUntitledNotePath,
  openGraphOnRight,
  openTabInLeaf,
  replaceTabInLeaf,
  setActiveTab,
  setSidebarCollapsed,
  setSplitRatio,
  setTabViewMode,
  type LeafNode,
  type SplitNode,
} from './layout'

test('createInitialLayout creates a single active leaf with optional initial tab', () => {
  const empty = createInitialLayout()
  assert.equal(empty.root.kind, 'leaf')
  assert.equal(empty.activeLeafId, empty.root.id)
  assert.equal(empty.root.tabs.length, 0)
  assert.equal(empty.root.activeTabId, null)

  const seeded = createInitialLayout({
    kind: 'note',
    notePath: 'Home.md',
    title: 'Home',
    viewMode: 'edit',
  })
  assert.equal(seeded.root.kind, 'leaf')
  const leaf = seeded.root as LeafNode
  assert.equal(leaf.tabs.length, 1)
  assert.equal(leaf.activeTabId, leaf.tabs[0].id)
  assert.equal(leaf.tabs[0].notePath, 'Home.md')
})

test('openTabInLeaf deduplicates tabs with same kind and notePath', () => {
  let layout = createInitialLayout({
    kind: 'note',
    notePath: 'Home.md',
    title: 'Home',
    viewMode: 'edit',
  })
  const leafId = layout.activeLeafId

  layout = openTabInLeaf(layout, leafId, {
    kind: 'note',
    notePath: 'Second.md',
    title: 'Second',
    viewMode: 'edit',
  })
  let leaf = findLeaf(layout.root, leafId)!
  assert.equal(leaf.tabs.length, 2)
  assert.equal(leaf.tabs.find((t) => t.id === leaf.activeTabId)?.notePath, 'Second.md')

  // Re-opening Home.md activates existing tab instead of duplicating
  layout = openTabInLeaf(layout, leafId, {
    kind: 'note',
    notePath: 'Home.md',
    title: 'Home',
    viewMode: 'preview',
  })
  leaf = findLeaf(layout.root, leafId)!
  assert.equal(leaf.tabs.length, 2)
  assert.equal(leaf.tabs.find((t) => t.id === leaf.activeTabId)?.notePath, 'Home.md')
})

test('moveOrSplitTab splits horizontally and vertically when dropping newTab on edges', () => {
  let layout = createInitialLayout({
    kind: 'note',
    notePath: 'A.md',
    title: 'A',
    viewMode: 'edit',
  })
  const firstLeafId = layout.activeLeafId

  layout = moveOrSplitTab(
    layout,
    { newTab: { kind: 'note', notePath: 'B.md', title: 'B', viewMode: 'edit' } },
    firstLeafId,
    'right'
  )
  assert.equal(layout.root.kind, 'split')
  const hSplit = layout.root as SplitNode
  assert.equal(hSplit.direction, 'horizontal')
  assert.equal(hSplit.ratio, 0.5)
  assert.equal(hSplit.first.kind, 'leaf')
  assert.equal(hSplit.second.kind, 'leaf')
  assert.equal(layout.activeLeafId, hSplit.second.id)
  assert.equal((hSplit.second as LeafNode).tabs[0].notePath, 'B.md')

  // Split the right pane vertically on top
  layout = moveOrSplitTab(
    layout,
    { newTab: { kind: 'graph', title: 'Graph View', viewMode: 'preview' } },
    hSplit.second.id,
    'top'
  )
  const leaves = listLeaves(layout.root)
  assert.equal(leaves.length, 3)
  const activeLeaf = findLeaf(layout.root, layout.activeLeafId)!
  assert.equal(activeLeaf.tabs[0].kind, 'graph')
})

test('moveOrSplitTab moving sole tab from one leaf to another leaf center collapses empty split', () => {
  let layout = createInitialLayout({
    kind: 'note',
    notePath: 'A.md',
    title: 'A',
    viewMode: 'edit',
  })
  const leafAId = layout.activeLeafId
  layout = moveOrSplitTab(
    layout,
    { newTab: { kind: 'note', notePath: 'B.md', title: 'B', viewMode: 'edit' } },
    leafAId,
    'right'
  )
  const leafBId = layout.activeLeafId
  const tabBId = findLeaf(layout.root, leafBId)!.tabs[0].id

  layout = moveOrSplitTab(layout, { leafId: leafBId, tabId: tabBId }, leafAId, 'center')
  assert.equal(layout.root.kind, 'leaf')
  const merged = layout.root as LeafNode
  assert.equal(merged.id, leafAId)
  assert.equal(merged.tabs.length, 2)
  assert.equal(merged.activeTabId, tabBId)
})

test('moveOrSplitTab dragging sole tab onto its own leaf edge is a safe no-op', () => {
  const layout = createInitialLayout({
    kind: 'note',
    notePath: 'Only.md',
    title: 'Only',
    viewMode: 'edit',
  })
  const leafId = layout.activeLeafId
  const tabId = (layout.root as LeafNode).tabs[0].id

  const next = moveOrSplitTab(layout, { leafId, tabId }, leafId, 'right')
  assert.equal(next.root.kind, 'leaf')
  assert.equal((next.root as LeafNode).tabs.length, 1)
  assert.equal((next.root as LeafNode).tabs[0].id, tabId)
})

test('closeTab activates neighbor and collapses empty split leaf, keeping root leaf when sole pane', () => {
  let layout = createInitialLayout({
    kind: 'note',
    notePath: 'A.md',
    title: 'A',
    viewMode: 'edit',
  })
  const leafAId = layout.activeLeafId
  layout = openTabInLeaf(layout, leafAId, {
    kind: 'note',
    notePath: 'A2.md',
    title: 'A2',
    viewMode: 'edit',
  })
  layout = moveOrSplitTab(
    layout,
    { newTab: { kind: 'note', notePath: 'B.md', title: 'B', viewMode: 'edit' } },
    leafAId,
    'right'
  )
  const leafBId = layout.activeLeafId
  const tabBId = findLeaf(layout.root, leafBId)!.tabs[0].id

  // Closing sole tab in Leaf B collapses the split back to Leaf A
  layout = closeTab(layout, leafBId, tabBId)
  assert.equal(layout.root.kind, 'leaf')
  assert.equal(layout.activeLeafId, leafAId)

  // Closing one of two tabs in Leaf A activates the remaining tab
  const leafA = findLeaf(layout.root, leafAId)!
  const secondTabId = leafA.tabs[1].id
  layout = closeTab(layout, leafAId, secondTabId)
  const afterOne = findLeaf(layout.root, leafAId)!
  assert.equal(afterOne.tabs.length, 1)
  assert.equal(afterOne.activeTabId, leafA.tabs[0].id)

  // Closing last tab in root leaf leaves empty root leaf
  layout = closeTab(layout, leafAId, afterOne.tabs[0].id)
  const emptyRoot = findLeaf(layout.root, leafAId)!
  assert.equal(emptyRoot.tabs.length, 0)
  assert.equal(emptyRoot.activeTabId, null)
})

test('setSplitRatio clamps to [0.15, 0.85] and setTabViewMode/setActiveTab update target tab', () => {
  let layout = createInitialLayout({
    kind: 'note',
    notePath: 'A.md',
    title: 'A',
    viewMode: 'edit',
  })
  const leafAId = layout.activeLeafId
  const tabAId = (layout.root as LeafNode).tabs[0].id
  layout = moveOrSplitTab(
    layout,
    { newTab: { kind: 'note', notePath: 'B.md', title: 'B', viewMode: 'edit' } },
    leafAId,
    'right'
  )
  const splitId = (layout.root as SplitNode).id

  layout = setSplitRatio(layout, splitId, 0.02)
  assert.equal((layout.root as SplitNode).ratio, 0.15)
  layout = setSplitRatio(layout, splitId, 0.99)
  assert.equal((layout.root as SplitNode).ratio, 0.85)
  layout = setSplitRatio(layout, splitId, 0.62)
  assert.equal((layout.root as SplitNode).ratio, 0.62)

  layout = setTabViewMode(layout, leafAId, tabAId, 'preview')
  assert.equal(findLeaf(layout.root, leafAId)!.tabs[0].viewMode, 'preview')

  layout = setActiveTab(layout, leafAId, tabAId)
  assert.equal(layout.activeLeafId, leafAId)
})

test('computeDropZone identifies left, right, top, bottom, and center regions', () => {
  const rect = { left: 100, top: 200, width: 400, height: 300 }
  assert.equal(computeDropZone(rect, 120, 350), 'left')
  assert.equal(computeDropZone(rect, 480, 350), 'right')
  assert.equal(computeDropZone(rect, 300, 220), 'top')
  assert.equal(computeDropZone(rect, 300, 480), 'bottom')
  assert.equal(computeDropZone(rect, 300, 350), 'center')
})

test('nextUntitledNotePath creates unique Untitled note in target folder or vault root', () => {
  assert.equal(nextUntitledNotePath([], ''), 'Untitled.md')
  assert.equal(nextUntitledNotePath(['Untitled.md'], ''), 'Untitled 1.md')
  assert.equal(
    nextUntitledNotePath(['untitled.md', 'Untitled 1.md', 'Untitled 2.md'], ''),
    'Untitled 3.md'
  )
  assert.equal(nextUntitledNotePath([], 'Projects/Notes'), 'Projects/Notes/Untitled.md')
  assert.equal(
    nextUntitledNotePath(['Projects/Notes/Untitled.md'], 'Projects/Notes/'),
    'Projects/Notes/Untitled 1.md'
  )
})

test('openGraphOnRight splits root to the right with Graph View and focuses existing Graph tab if already open', () => {
  const initial = createInitialLayout({
    kind: 'note',
    notePath: 'Home.md',
    title: 'Home',
    viewMode: 'edit',
  })

  const withGraph = openGraphOnRight(initial)
  assert.equal(withGraph.root.kind, 'split')
  const split = withGraph.root as SplitNode
  assert.equal(split.direction, 'horizontal')
  assert.equal(split.ratio, 0.65)
  assert.equal(split.second.kind, 'leaf')
  const graphLeaf = split.second as LeafNode
  assert.equal(graphLeaf.tabs[0].kind, 'graph')
  assert.equal(withGraph.activeLeafId, graphLeaf.id)

  // Calling again focuses existing Graph tab without creating a second split
  const again = openGraphOnRight({ ...withGraph, activeLeafId: (split.first as LeafNode).id })
  assert.equal(listLeaves(again.root).length, 2)
  assert.equal(again.activeLeafId, graphLeaf.id)
})

test('replaceTabInLeaf transforms a New Tab in-place and nextUntitledBasePath avoids collisions', () => {
  const layout = createInitialLayout({
    kind: 'new-tab',
    title: 'New Tab',
    viewMode: 'edit',
  })
  const leafId = layout.activeLeafId
  const tabId = (layout.root as LeafNode).tabs[0].id

  const replaced = replaceTabInLeaf(layout, leafId, tabId, {
    kind: 'base',
    notePath: 'Untitled.base',
    title: 'Untitled',
    viewMode: 'preview',
  })
  const leaf = findLeaf(replaced.root, leafId)!
  assert.equal(leaf.tabs.length, 1)
  assert.equal(leaf.tabs[0].id, tabId)
  assert.equal(leaf.tabs[0].kind, 'base')
  assert.equal(leaf.tabs[0].notePath, 'Untitled.base')

  assert.equal(nextUntitledBasePath([], ''), 'Untitled.base')
  assert.equal(nextUntitledBasePath(['Untitled.base'], 'DB'), 'DB/Untitled.base')
  assert.equal(nextUntitledBasePath(['DB/Untitled.base'], 'DB'), 'DB/Untitled 1.base')
})

test('responsive sidebars start collapsed on narrow viewports and open on wide viewports', () => {
  const narrow = createResponsiveSidebarState(780)
  assert.equal(narrow.isNarrow, true)
  assert.equal(narrow.leftCollapsed, true)
  assert.equal(narrow.rightCollapsed, true)

  const wide = createResponsiveSidebarState(1280)
  assert.equal(wide.isNarrow, false)
  assert.equal(wide.leftCollapsed, false)
  assert.equal(wide.rightCollapsed, false)

  // Non-positive width defaults to wide (e.g. hidden/unmeasured frame)
  const zero = createResponsiveSidebarState(0)
  assert.equal(zero.isNarrow, false)
  assert.equal(zero.leftCollapsed, false)
  assert.equal(zero.rightCollapsed, false)
})

test('applyViewportWidth collapses both sidebars when narrowing and restores wide preference when widening', () => {
  let state = createResponsiveSidebarState(1280)
  // User closes right sidebar on wide screen
  state = setSidebarCollapsed(state, 'right', true, 1280)
  assert.equal(state.leftCollapsed, false)
  assert.equal(state.rightCollapsed, true)

  // Shrink below breakpoint -> both collapse
  const narrowed = applyViewportWidth(state, NARROW_VIEWPORT_BREAKPOINT - 40)
  assert.equal(narrowed.changed, true)
  assert.equal(narrowed.next.isNarrow, true)
  assert.equal(narrowed.next.leftCollapsed, true)
  assert.equal(narrowed.next.rightCollapsed, true)

  // User manually opens left sidebar while still narrow -> small resize must not re-collapse it
  const openedLeft = setSidebarCollapsed(narrowed.next, 'left', false, 800)
  assert.equal(openedLeft.leftCollapsed, false)
  assert.equal(openedLeft.rightCollapsed, true)

  const jitter = applyViewportWidth(openedLeft, 760)
  assert.equal(jitter.changed, false)
  assert.equal(jitter.next.leftCollapsed, false)

  // Hidden tab (width = 0) should be ignored
  const hidden = applyViewportWidth(openedLeft, 0)
  assert.equal(hidden.changed, false)
  assert.equal(hidden.next.isNarrow, true)

  // Widen back above breakpoint -> restores original wide-screen preference (left open, right closed)
  const widened = applyViewportWidth(openedLeft, 1200)
  assert.equal(widened.changed, true)
  assert.equal(widened.next.isNarrow, false)
  assert.equal(widened.next.leftCollapsed, false)
  assert.equal(widened.next.rightCollapsed, true)
})

test('setSidebarCollapsed keeps sidebars mutually exclusive on very narrow screens (< 720px)', () => {
  let state = createResponsiveSidebarState(640)
  assert.equal(state.leftCollapsed, true)
  assert.equal(state.rightCollapsed, true)

  state = setSidebarCollapsed(state, 'left', false, 640)
  assert.equal(state.leftCollapsed, false)
  assert.equal(state.rightCollapsed, true)

  state = setSidebarCollapsed(state, 'right', false, 640)
  assert.equal(state.leftCollapsed, true)
  assert.equal(state.rightCollapsed, false)
})
