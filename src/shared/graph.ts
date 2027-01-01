// Interactive HTML5 Canvas force-directed Graph View for Vault Studio.
// Zero external dependencies, HiDPI aware, Orca theme-reactive, cools to 0% CPU when settled.

import type { GraphEdge, GraphNode } from '../protocol'

export interface GraphCallbacks {
  onSelectNode: (nodeId: string, unresolved?: boolean) => void
  onHoverNode?: (node: GraphNode | null) => void
}

interface SimNode {
  data: GraphNode
  x: number
  y: number
  vx: number
  vy: number
  radius: number
  visible: boolean
  fx: number | null
  fy: number | null
}

interface SimEdge {
  source: SimNode
  target: SimNode
}

interface ThemePalette {
  background: string
  foreground: string
  accent: string
  border: string
  mutedForeground: string
  isDark: boolean
}

const DEFAULT_THEME: ThemePalette = {
  background: '#18181b',
  foreground: '#e4e4e7',
  accent: '#7c6af7',
  border: '#3f3f46',
  mutedForeground: '#a1a1aa',
  isDark: true,
}

function parseColorLuminance(color: string): number | null {
  const trimmed = color.trim()
  if (!trimmed) return null

  const hexMatch = trimmed.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (hexMatch) {
    let hex = hexMatch[1]
    if (hex.length === 3) {
      hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2]
    }
    const r = parseInt(hex.slice(0, 2), 16) / 255
    const g = parseInt(hex.slice(2, 4), 16) / 255
    const b = parseInt(hex.slice(4, 6), 16) / 255
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }

  const rgbMatch = trimmed.match(/^rgba?\(\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)/i)
  if (rgbMatch) {
    const r = Number(rgbMatch[1]) / 255
    const g = Number(rgbMatch[2]) / 255
    const b = Number(rgbMatch[3]) / 255
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }

  return null
}

function computeNodeRadius(node: GraphNode): number {
  if (node.unresolved) return 4.5
  return Math.min(14, 4.8 + Math.sqrt(Math.max(0, node.degree)) * 1.9)
}

export class ObsidianGraph {
  private readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D | null
  private readonly callbacks: GraphCallbacks

  private nodes: SimNode[] = []
  private nodeById = new Map<string, SimNode>()
  private edges: SimEdge[] = []
  private neighbors = new Map<string, Set<string>>()

  private activeNodeId: string | null = null
  private hoveredNodeId: string | null = null
  private filterQuery = ''
  private filterTag: string | null = null

  private width = 300
  private height = 200
  private dpr = 1

  // Camera transform: screen = world * scale + center + (tx, ty)
  private tx = 0
  private ty = 0
  private scale = 1

  // Simulation state
  private alpha = 0
  private rafId: number | null = null
  private needsRender = false
  private destroyed = false

  // Pointer interaction state
  private activePointerId: number | null = null
  private pointerDownX = 0
  private pointerDownY = 0
  private lastPointerX = 0
  private lastPointerY = 0
  private pointerMoved = false
  private draggingNode: SimNode | null = null
  private panning = false

  private theme: ThemePalette = { ...DEFAULT_THEME }
  private resizeObserver: ResizeObserver | null = null

  // Bound event listeners
  private readonly onPointerDownBound: (e: PointerEvent) => void
  private readonly onPointerMoveBound: (e: PointerEvent) => void
  private readonly onPointerUpBound: (e: PointerEvent) => void
  private readonly onPointerLeaveBound: () => void
  private readonly onWheelBound: (e: WheelEvent) => void

  constructor(canvas: HTMLCanvasElement, callbacks: GraphCallbacks) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')
    this.callbacks = callbacks

    this.canvas.style.touchAction = 'none'
    this.canvas.style.cursor = 'grab'

    this.onPointerDownBound = this.handlePointerDown.bind(this)
    this.onPointerMoveBound = this.handlePointerMove.bind(this)
    this.onPointerUpBound = this.handlePointerUp.bind(this)
    this.onPointerLeaveBound = this.handlePointerLeave.bind(this)
    this.onWheelBound = this.handleWheel.bind(this)

    this.canvas.addEventListener('pointerdown', this.onPointerDownBound)
    this.canvas.addEventListener('pointermove', this.onPointerMoveBound)
    this.canvas.addEventListener('pointerup', this.onPointerUpBound)
    this.canvas.addEventListener('pointercancel', this.onPointerUpBound)
    this.canvas.addEventListener('pointerleave', this.onPointerLeaveBound)
    this.canvas.addEventListener('wheel', this.onWheelBound, { passive: false })

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize())
      this.resizeObserver.observe(this.canvas)
    }

    this.refreshTheme()
    this.resize()
  }

  public setData(nodes: GraphNode[], edges: GraphEdge[], activeNodeId?: string | null): void {
    const prevPositions = new Map<string, { x: number; y: number; vx: number; vy: number }>()
    for (const n of this.nodes) {
      prevPositions.set(n.data.id, { x: n.x, y: n.y, vx: n.vx, vy: n.vy })
    }

    const goldenAngle = Math.PI * (3 - Math.sqrt(5))
    const nextNodes: SimNode[] = []
    const nextMap = new Map<string, SimNode>()
    let hasBrandNewNodes = false

    nodes.forEach((node, index) => {
      const prev = prevPositions.get(node.id)
      const angle = index * goldenAngle
      const spread = 24 * Math.sqrt(index + 1)
      const simNode: SimNode = {
        data: node,
        x: prev ? prev.x : Math.cos(angle) * spread,
        y: prev ? prev.y : Math.sin(angle) * spread,
        vx: prev ? prev.vx * 0.5 : 0,
        vy: prev ? prev.vy * 0.5 : 0,
        radius: computeNodeRadius(node),
        visible: true,
        fx: null,
        fy: null,
      }
      if (!prev) hasBrandNewNodes = true
      nextNodes.push(simNode)
      nextMap.set(node.id, simNode)
    })

    const nextEdges: SimEdge[] = []
    const nextNeighbors = new Map<string, Set<string>>()

    for (const e of edges) {
      const src = nextMap.get(e.source)
      const tgt = nextMap.get(e.target)
      if (!src || !tgt || src === tgt) continue
      nextEdges.push({ source: src, target: tgt })

      let srcSet = nextNeighbors.get(src.data.id)
      if (!srcSet) {
        srcSet = new Set()
        nextNeighbors.set(src.data.id, srcSet)
      }
      srcSet.add(tgt.data.id)

      let tgtSet = nextNeighbors.get(tgt.data.id)
      if (!tgtSet) {
        tgtSet = new Set()
        nextNeighbors.set(tgt.data.id, tgtSet)
      }
      tgtSet.add(src.data.id)
    }

    this.nodes = nextNodes
    this.nodeById = nextMap
    this.edges = nextEdges
    this.neighbors = nextNeighbors

    if (activeNodeId !== undefined) {
      this.activeNodeId = activeNodeId
    }
    if (this.hoveredNodeId && !nextMap.has(this.hoveredNodeId)) {
      this.setHoveredNode(null)
    }

    this.applyFilterToNodes()

    // Warm up layout synchronously for initial load so nodes open already nicely spaced
    if (prevPositions.size === 0 && this.nodes.length > 0) {
      this.alpha = 1
      const warmupTicks = this.nodes.length > 300 ? 20 : 45
      for (let t = 0; t < warmupTicks; t++) {
        this.stepSimulation()
      }
      this.resetView()
    } else if (hasBrandNewNodes) {
      this.alpha = Math.max(this.alpha, 0.55)
    } else {
      this.alpha = Math.max(this.alpha, 0.12)
    }

    this.scheduleFrame()
  }

  public setFilter(query: string, tag?: string | null): void {
    this.filterQuery = query.trim().toLowerCase()
    this.filterTag = tag ? tag.replace(/^#/, '').trim().toLowerCase() : null
    this.applyFilterToNodes()

    if (this.hoveredNodeId) {
      const hovered = this.nodeById.get(this.hoveredNodeId)
      if (!hovered || !hovered.visible) {
        this.setHoveredNode(null)
      }
    }

    this.requestRender()
  }

  public setActiveNode(nodeId: string | null): void {
    if (this.activeNodeId === nodeId) return
    this.activeNodeId = nodeId
    this.requestRender()
  }

  public refreshTheme(): void {
    if (typeof document === 'undefined' || typeof getComputedStyle === 'undefined') {
      this.theme = { ...DEFAULT_THEME }
      return
    }

    const styles = getComputedStyle(document.documentElement)
    const readVar = (name: string, fallback: string): string => {
      const val = styles.getPropertyValue(name).trim()
      return val || fallback
    }

    const background = readVar('--orca-background', DEFAULT_THEME.background)
    const foreground = readVar('--orca-foreground', DEFAULT_THEME.foreground)
    const accent = readVar('--orca-accent', DEFAULT_THEME.accent)
    const border = readVar('--orca-border', DEFAULT_THEME.border)
    const mutedForeground = readVar('--orca-muted-foreground', DEFAULT_THEME.mutedForeground)

    const lum = parseColorLuminance(background)
    const isDark = lum === null ? true : lum < 0.5

    this.theme = {
      background,
      foreground,
      accent,
      border,
      mutedForeground,
      isDark,
    }

    this.requestRender()
  }

  public zoomIn(): void {
    this.zoomAt(this.width / 2, this.height / 2, 1.25)
  }

  public zoomOut(): void {
    this.zoomAt(this.width / 2, this.height / 2, 1 / 1.25)
  }

  public resetView(): void {
    const visibleNodes = this.nodes.filter((n) => n.visible)
    if (visibleNodes.length === 0) {
      this.tx = 0
      this.ty = 0
      this.scale = 1
      this.requestRender()
      return
    }

    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity

    for (const n of visibleNodes) {
      if (n.x < minX) minX = n.x
      if (n.x > maxX) maxX = n.x
      if (n.y < minY) minY = n.y
      if (n.y > maxY) maxY = n.y
    }

    const spanX = Math.max(80, maxX - minX + 80)
    const spanY = Math.max(80, maxY - minY + 80)
    const fitScale = Math.min(this.width / spanX, this.height / spanY) * 0.85
    this.scale = Math.max(0.25, Math.min(2.2, fitScale))

    const centerX = (minX + maxX) / 2
    const centerY = (minY + maxY) / 2
    this.tx = -centerX * this.scale
    this.ty = -centerY * this.scale

    this.requestRender()
  }

  public resize(): void {
    if (this.destroyed) return
    const rect = this.canvas.getBoundingClientRect()
    const parentRect = this.canvas.parentElement?.getBoundingClientRect()
    const cssWidth = Math.max(1, Math.floor(rect.width || parentRect?.width || this.canvas.width || 300))
    const cssHeight = Math.max(1, Math.floor(rect.height || parentRect?.height || this.canvas.height || 200))
    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 3) : 1

    this.width = cssWidth
    this.height = cssHeight
    this.dpr = dpr

    const targetW = Math.floor(cssWidth * dpr)
    const targetH = Math.floor(cssHeight * dpr)
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW
      this.canvas.height = targetH
    }

    this.requestRender()
  }

  public destroy(): void {
    this.destroyed = true
    if (this.rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    this.canvas.removeEventListener('pointerdown', this.onPointerDownBound)
    this.canvas.removeEventListener('pointermove', this.onPointerMoveBound)
    this.canvas.removeEventListener('pointerup', this.onPointerUpBound)
    this.canvas.removeEventListener('pointercancel', this.onPointerUpBound)
    this.canvas.removeEventListener('pointerleave', this.onPointerLeaveBound)
    this.canvas.removeEventListener('wheel', this.onWheelBound)
    if (this.resizeObserver) {
      this.resizeObserver.disconnect()
      this.resizeObserver = null
    }
    this.nodes = []
    this.nodeById.clear()
    this.edges = []
    this.neighbors.clear()
  }

  private applyFilterToNodes(): void {
    const q = this.filterQuery
    const t = this.filterTag

    for (const node of this.nodes) {
      let ok = true
      if (q) {
        const inLabel = node.data.label.toLowerCase().includes(q)
        const inId = node.data.id.toLowerCase().includes(q)
        const inFolder = node.data.folder.toLowerCase().includes(q)
        const inTags = node.data.tags.some((tg) => tg.toLowerCase().includes(q))
        ok = inLabel || inId || inFolder || inTags
      }
      if (ok && t) {
        ok = node.data.tags.some((tg) => {
          const clean = tg.replace(/^#/, '').toLowerCase()
          return clean === t || clean.startsWith(`${t}/`)
        })
      }
      node.visible = ok
    }
  }

  private screenToWorld(sx: number, sy: number): { x: number; y: number } {
    return {
      x: (sx - this.width / 2 - this.tx) / this.scale,
      y: (sy - this.height / 2 - this.ty) / this.scale,
    }
  }

  private worldToScreen(wx: number, wy: number): { x: number; y: number } {
    return {
      x: wx * this.scale + this.width / 2 + this.tx,
      y: wy * this.scale + this.height / 2 + this.ty,
    }
  }

  private zoomAt(sx: number, sy: number, factor: number): void {
    const nextScale = Math.max(0.15, Math.min(5, this.scale * factor))
    if (nextScale === this.scale) return
    const ratio = nextScale / this.scale
    const cx = sx - this.width / 2
    const cy = sy - this.height / 2
    this.tx = cx - (cx - this.tx) * ratio
    this.ty = cy - (cy - this.ty) * ratio
    this.scale = nextScale
    this.requestRender()
  }

  private hitTestNode(sx: number, sy: number): SimNode | null {
    const world = this.screenToWorld(sx, sy)
    const minWorldHit = 10 / this.scale
    let best: SimNode | null = null
    let bestDistSq = Infinity

    for (let i = this.nodes.length - 1; i >= 0; i--) {
      const node = this.nodes[i]
      if (!node.visible) continue
      const hitRadius = Math.max(node.radius + 4 / this.scale, minWorldHit)
      const dx = world.x - node.x
      const dy = world.y - node.y
      const distSq = dx * dx + dy * dy
      if (distSq <= hitRadius * hitRadius && distSq < bestDistSq) {
        best = node
        bestDistSq = distSq
      }
    }

    return best
  }

  private setHoveredNode(node: SimNode | null): void {
    const nextId = node ? node.data.id : null
    if (this.hoveredNodeId === nextId) return
    this.hoveredNodeId = nextId
    this.callbacks.onHoverNode?.(node ? node.data : null)
    this.requestRender()
  }

  private getCanvasPoint(e: PointerEvent | WheelEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect()
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    }
  }

  private handlePointerDown(e: PointerEvent): void {
    if (e.button !== 0) return
    const pt = this.getCanvasPoint(e)
    this.activePointerId = e.pointerId
    this.pointerDownX = pt.x
    this.pointerDownY = pt.y
    this.lastPointerX = pt.x
    this.lastPointerY = pt.y
    this.pointerMoved = false

    const hit = this.hitTestNode(pt.x, pt.y)
    if (hit) {
      this.draggingNode = hit
      this.panning = false
      this.canvas.style.cursor = 'grabbing'
    } else {
      this.draggingNode = null
      this.panning = true
      this.canvas.style.cursor = 'grabbing'
    }

    if (typeof this.canvas.setPointerCapture === 'function') {
      try {
        this.canvas.setPointerCapture(e.pointerId)
      } catch {
        // Ignore capture errors in synthetic events
      }
    }
  }

  private handlePointerMove(e: PointerEvent): void {
    const pt = this.getCanvasPoint(e)

    if (this.activePointerId === e.pointerId) {
      const dxTotal = pt.x - this.pointerDownX
      const dyTotal = pt.y - this.pointerDownY
      if (!this.pointerMoved && dxTotal * dxTotal + dyTotal * dyTotal > 16) {
        this.pointerMoved = true
      }

      if (this.draggingNode && this.pointerMoved) {
        const world = this.screenToWorld(pt.x, pt.y)
        this.draggingNode.fx = world.x
        this.draggingNode.fy = world.y
        this.draggingNode.x = world.x
        this.draggingNode.y = world.y
        this.draggingNode.vx = 0
        this.draggingNode.vy = 0
        this.alpha = Math.max(this.alpha, 0.28)
        this.scheduleFrame()
      } else if (this.panning) {
        this.tx += pt.x - this.lastPointerX
        this.ty += pt.y - this.lastPointerY
        this.requestRender()
      }

      this.lastPointerX = pt.x
      this.lastPointerY = pt.y
      return
    }

    // Hover detection when no button held
    const hit = this.hitTestNode(pt.x, pt.y)
    this.setHoveredNode(hit)
    this.canvas.style.cursor = hit ? 'pointer' : 'grab'
  }

  private handlePointerUp(e: PointerEvent): void {
    if (this.activePointerId !== e.pointerId) return

    const clickedNode = this.draggingNode && !this.pointerMoved ? this.draggingNode : null

    if (this.draggingNode) {
      this.draggingNode.fx = null
      this.draggingNode.fy = null
      if (this.pointerMoved) {
        this.alpha = Math.max(this.alpha, 0.18)
        this.scheduleFrame()
      }
    }

    this.activePointerId = null
    this.draggingNode = null
    this.panning = false

    const pt = this.getCanvasPoint(e)
    const hit = this.hitTestNode(pt.x, pt.y)
    this.canvas.style.cursor = hit ? 'pointer' : 'grab'

    if (typeof this.canvas.releasePointerCapture === 'function') {
      try {
        this.canvas.releasePointerCapture(e.pointerId)
      } catch {
        // Ignore release errors
      }
    }

    if (clickedNode) {
      this.callbacks.onSelectNode(clickedNode.data.id, Boolean(clickedNode.data.unresolved))
    }
  }

  private handlePointerLeave(): void {
    if (this.activePointerId !== null) return
    this.setHoveredNode(null)
    this.canvas.style.cursor = 'grab'
  }

  private handleWheel(e: WheelEvent): void {
    e.preventDefault()
    const pt = this.getCanvasPoint(e)
    const delta = Math.max(-180, Math.min(180, e.deltaY))
    const factor = Math.exp(-delta * 0.0018)
    this.zoomAt(pt.x, pt.y, factor)
  }

  private stepSimulation(): void {
    const nodes = this.nodes
    const n = nodes.length
    if (n === 0) return

    const alpha = this.alpha
    const repelStrength = n > 250 ? 1100 : 1900
    const maxRepelDistSq = n > 350 ? 220 * 220 : Infinity
    const damping = 0.84
    const centerGravity = 0.014
    const linkStrength = 0.065

    // 1. Repulsion (O(N^2), cleanly capped)
    for (let i = 0; i < n; i++) {
      const a = nodes[i]
      for (let j = i + 1; j < n; j++) {
        const b = nodes[j]
        let dx = b.x - a.x
        let dy = b.y - a.y
        let distSq = dx * dx + dy * dy

        if (distSq > maxRepelDistSq) continue

        if (distSq < 0.01) {
          dx = (i % 2 === 0 ? 1 : -1) * 0.5
          dy = (j % 2 === 0 ? 1 : -1) * 0.5
          distSq = dx * dx + dy * dy
        }

        const clampedDistSq = Math.max(distSq, 64)
        const force = Math.min(18, (repelStrength * alpha) / clampedDistSq)
        const invDist = 1 / Math.sqrt(distSq)
        const fx = dx * invDist * force
        const fy = dy * invDist * force

        if (a.fx === null) {
          a.vx -= fx
          a.vy -= fy
        }
        if (b.fx === null) {
          b.vx += fx
          b.vy += fy
        }
      }
    }

    // 2. Spring attraction along edges
    for (let i = 0; i < this.edges.length; i++) {
      const { source, target } = this.edges[i]
      const dx = target.x - source.x
      const dy = target.y - source.y
      const dist = Math.sqrt(dx * dx + dy * dy) || 0.001
      const restLen = 72 + (source.radius + target.radius) * 1.6
      const displacement = dist - restLen
      const force = displacement * linkStrength * alpha
      const fx = (dx / dist) * force
      const fy = (dy / dist) * force

      if (source.fx === null) {
        source.vx += fx
        source.vy += fy
      }
      if (target.fx === null) {
        target.vx -= fx
        target.vy -= fy
      }
    }

    // 3. Center gravity + damping + position integration
    const maxSpeed = 28
    for (let i = 0; i < n; i++) {
      const node = nodes[i]
      if (node.fx !== null && node.fy !== null) {
        node.x = node.fx
        node.y = node.fy
        node.vx = 0
        node.vy = 0
        continue
      }

      node.vx -= node.x * centerGravity * alpha
      node.vy -= node.y * centerGravity * alpha

      node.vx *= damping
      node.vy *= damping

      const speedSq = node.vx * node.vx + node.vy * node.vy
      if (speedSq > maxSpeed * maxSpeed) {
        const s = maxSpeed / Math.sqrt(speedSq)
        node.vx *= s
        node.vy *= s
      }

      node.x += node.vx
      node.y += node.vy
    }

    // Cool alpha smoothly unless actively dragging a node
    if (!this.draggingNode) {
      this.alpha *= 0.978
      if (this.alpha < 0.004) {
        this.alpha = 0
      }
    }
  }

  private requestRender(): void {
    this.needsRender = true
    this.scheduleFrame()
  }

  private scheduleFrame(): void {
    if (this.destroyed || this.rafId !== null) return
    if (typeof requestAnimationFrame === 'undefined') {
      this.render()
      return
    }
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null
      if (this.destroyed) return

      const simulating = this.alpha > 0 || (this.draggingNode !== null && this.pointerMoved)
      if (simulating) {
        this.stepSimulation()
      }

      if (simulating || this.needsRender) {
        this.needsRender = false
        this.render()
      }

      if (this.alpha > 0 || (this.draggingNode !== null && this.pointerMoved)) {
        this.scheduleFrame()
      }
    })
  }

  private render(): void {
    const ctx = this.ctx
    if (!ctx) return

    const { width, height, dpr, theme } = this

    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    // 1. Background
    ctx.fillStyle = theme.background
    ctx.fillRect(0, 0, width, height)

    // 2. Subtle world-aligned dot grid
    this.drawDotGrid(ctx)

    // 3. Determine hover highlight neighborhood
    const hoveredId = this.hoveredNodeId
    const connectedIds = hoveredId ? this.neighbors.get(hoveredId) ?? null : null
    const isHighlightedNode = (id: string): boolean => {
      if (!hoveredId) return true
      return id === hoveredId || Boolean(connectedIds?.has(id))
    }

    // 4. Draw edges
    ctx.lineCap = 'round'
    for (let i = 0; i < this.edges.length; i++) {
      const { source, target } = this.edges[i]
      if (!source.visible || !target.visible) continue

      const edgeFocused =
        hoveredId !== null && (source.data.id === hoveredId || target.data.id === hoveredId)

      const p1 = this.worldToScreen(source.x, source.y)
      const p2 = this.worldToScreen(target.x, target.y)

      // Frustum cull edges completely outside canvas
      if (
        (p1.x < -40 && p2.x < -40) ||
        (p1.x > width + 40 && p2.x > width + 40) ||
        (p1.y < -40 && p2.y < -40) ||
        (p1.y > height + 40 && p2.y > height + 40)
      ) {
        continue
      }

      ctx.beginPath()
      ctx.moveTo(p1.x, p1.y)
      ctx.lineTo(p2.x, p2.y)

      if (edgeFocused) {
        ctx.strokeStyle = theme.accent
        ctx.globalAlpha = 0.88
        ctx.lineWidth = 1.75
      } else if (hoveredId !== null) {
        ctx.strokeStyle = theme.border
        ctx.globalAlpha = 0.14
        ctx.lineWidth = 1
      } else {
        ctx.strokeStyle = theme.border
        ctx.globalAlpha = theme.isDark ? 0.55 : 0.65
        ctx.lineWidth = 1
      }
      ctx.stroke()
    }

    // 5. Draw nodes
    for (let i = 0; i < this.nodes.length; i++) {
      const node = this.nodes[i]
      if (!node.visible) continue

      const pos = this.worldToScreen(node.x, node.y)
      const r = Math.max(2.5, node.radius * Math.min(1.6, Math.max(0.65, Math.sqrt(this.scale))))
      if (pos.x < -r - 20 || pos.x > width + r + 20 || pos.y < -r - 20 || pos.y > height + r + 20) {
        continue
      }

      const isActive = node.data.id === this.activeNodeId
      const isHovered = node.data.id === hoveredId
      const highlighted = isHighlightedNode(node.data.id)
      const unresolved = Boolean(node.data.unresolved)

      ctx.save()
      ctx.globalAlpha = highlighted ? 1 : 0.18

      // Distinct accent ring for active/selected node
      if (isActive) {
        ctx.beginPath()
        ctx.arc(pos.x, pos.y, r + 4.5, 0, Math.PI * 2)
        ctx.strokeStyle = theme.accent
        ctx.lineWidth = 2.2
        ctx.stroke()

        ctx.beginPath()
        ctx.arc(pos.x, pos.y, r + 7.5, 0, Math.PI * 2)
        ctx.strokeStyle = theme.accent
        ctx.globalAlpha = highlighted ? 0.25 : 0.08
        ctx.lineWidth = 2
        ctx.stroke()
        ctx.globalAlpha = highlighted ? 1 : 0.18
      }

      // Node circle
      ctx.beginPath()
      ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2)

      if (unresolved) {
        ctx.fillStyle = theme.background
        ctx.fill()
        ctx.setLineDash([3, 2.5])
        ctx.strokeStyle = isHovered ? theme.accent : theme.mutedForeground
        ctx.lineWidth = isHovered ? 1.8 : 1.4
        ctx.stroke()
        ctx.setLineDash([])
      } else {
        ctx.fillStyle = isHovered || isActive ? theme.accent : theme.foreground
        ctx.fill()

        if (isHovered) {
          ctx.beginPath()
          ctx.arc(pos.x, pos.y, r + 2.5, 0, Math.PI * 2)
          ctx.strokeStyle = theme.accent
          ctx.lineWidth = 1.6
          ctx.stroke()
        }
      }

      ctx.restore()
    }

    // 6. Draw labels on top of nodes
    const fontSize = Math.max(10, Math.min(13, 11 * Math.pow(this.scale, 0.2)))
    ctx.font = `500 ${fontSize.toFixed(1)}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'

    for (let i = 0; i < this.nodes.length; i++) {
      const node = this.nodes[i]
      if (!node.visible) continue

      const isActive = node.data.id === this.activeNodeId
      const isHovered = node.data.id === hoveredId
      const isNeighbor = Boolean(hoveredId && connectedIds?.has(node.data.id))

      const showLabel =
        isHovered ||
        isActive ||
        isNeighbor ||
        this.scale >= 0.62 ||
        (node.data.degree >= 4 && this.scale >= 0.38)

      if (!showLabel) continue

      const pos = this.worldToScreen(node.x, node.y)
      if (pos.x < -80 || pos.x > width + 80 || pos.y < -40 || pos.y > height + 40) {
        continue
      }

      const r = Math.max(2.5, node.radius * Math.min(1.6, Math.max(0.65, Math.sqrt(this.scale))))
      const rawLabel = node.data.label
      const label =
        !isHovered && !isActive && rawLabel.length > 26 ? `${rawLabel.slice(0, 25)}…` : rawLabel

      const highlighted = isHighlightedNode(node.data.id)
      const labelY = pos.y + r + (isActive ? 7 : 4)

      ctx.save()
      ctx.globalAlpha = highlighted ? (node.data.unresolved ? 0.72 : 0.92) : 0.14

      // Subtle background halo so labels stay readable over edges
      ctx.lineWidth = 3
      ctx.strokeStyle = theme.background
      ctx.lineJoin = 'round'
      ctx.strokeText(label, pos.x, labelY)

      ctx.fillStyle = isHovered || isActive ? theme.accent : node.data.unresolved ? theme.mutedForeground : theme.foreground
      ctx.fillText(label, pos.x, labelY)
      ctx.restore()
    }

    ctx.restore()
  }

  private drawDotGrid(ctx: CanvasRenderingContext2D): void {
    const step = 36 * this.scale
    if (step < 14 || step > 140) return

    const offsetX = ((this.width / 2 + this.tx) % step + step) % step
    const offsetY = ((this.height / 2 + this.ty) % step + step) % step

    ctx.save()
    ctx.fillStyle = this.theme.border
    ctx.globalAlpha = this.theme.isDark ? 0.28 : 0.35

    for (let x = offsetX; x < this.width; x += step) {
      for (let y = offsetY; y < this.height; y += step) {
        ctx.fillRect(x, y, 1.2, 1.2)
      }
    }
    ctx.restore()
  }
}
