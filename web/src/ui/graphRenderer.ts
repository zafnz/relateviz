/**
 * The graph renderer adapter (ADR-0023): the only module that imports
 * force-graph. It draws a `Graph` with a continuously running force layout,
 * and takes later changes incrementally so the existing arrangement stays
 * in place.
 */
import ForceGraph from 'force-graph'
import { curvatures, freeDirection, labelColour, loopIndices, nodeCaption } from '../core/appearance.ts'
import type { Graph, GraphChange, GraphNode, GraphRelationship } from '../core/graph.ts'

const NODE_RADIUS = 8
/** How far a new node starts from a node it is connected to. */
const NEW_NODE_SPREAD = 30
const LINK_DISTANCE = 70
const CHARGE = -150
/** Size of the first self-loop and the step between nested ones. */
const LOOP_SIZE = 0.45
const LOOP_STEP = 0.2
/** Layout steps after a change at which `fit` takes effect: early, and settled. */
const FIT_AT_TICKS = [40, 160]
/** The closest zoom, so fitting a few nodes does not blow them up. */
const MAX_ZOOM = 4
/** Below this zoom, captions and relationship types are not drawn. */
const TEXT_MIN_SCALE = 0.7

interface ViewNode {
  id: string
  entry: GraphNode
  x?: number
  y?: number
  fx?: number
  fy?: number
}

interface ViewLink {
  id: string
  entry: GraphRelationship
  source: string | ViewNode
  target: string | ViewNode
  /** Set by force-graph while drawing: the curve's control points. */
  __controlPoints?: number[] | null
}

type Point = { x: number; y: number }

/** Where force-graph leaves the curve it drew for a link. */
const controlPoints = (l: ViewLink) => l['__controlPoints']

export interface RendererEvents {
  /** A node or relationship was clicked, or the background (`undefined`). */
  onSelect(key: string | undefined): void
  /** The set of pinned nodes may have changed. */
  onPinChange(pinned: ReadonlySet<string>): void
}

export interface GraphRenderer {
  apply(change: GraphChange): void
  /** Highlight a node or relationship, or nothing. */
  select(key: string | undefined): void
  unpin(nodeKey: string): void
  /** Zoom to show the whole graph once the layout has spread it out. */
  fit(): void
  destroy(): void
}

/** The point at `t` along a straight, quadratic or cubic curve. */
function curvePoint(s: Point, e: Point, cp: readonly number[] | null | undefined, t: number): Point {
  const u = 1 - t
  const [c1x = 0, c1y = 0, c2x = 0, c2y = 0] = cp ?? []
  if (!cp) return { x: s.x + (e.x - s.x) * t, y: s.y + (e.y - s.y) * t }
  if (cp.length === 2) {
    return { x: u * u * s.x + 2 * u * t * c1x + t * t * e.x, y: u * u * s.y + 2 * u * t * c1y + t * t * e.y }
  }
  return {
    x: u * u * u * s.x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * e.x,
    y: u * u * u * s.y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * e.y,
  }
}

/** A CSS colour, such as a system colour, resolved to `rgb(…)` for the canvas. */
function cssColour(container: HTMLElement, colour: string): string {
  const probe = document.createElement('span')
  probe.style.color = colour
  container.append(probe)
  const resolved = getComputedStyle(probe).color
  probe.remove()
  return resolved
}

function withAlpha(rgb: string, alpha: number): string {
  const [r = 0, g = 0, b = 0] = rgb.match(/\d+(\.\d+)?/g)?.map(Number) ?? []
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

const isPlaced = (n: string | ViewNode): n is ViewNode & Point =>
  typeof n !== 'string' && n.x !== undefined && n.y !== undefined

export function createGraphRenderer(container: HTMLElement, graph: Graph, events: RendererEvents): GraphRenderer {
  const nodes = new Map<string, ViewNode>()
  const links = new Map<string, ViewLink>()
  let curve = new Map<string, number>()
  let loops = new Map<string, number>()
  /** For each node key, the keys of the nodes it is connected to. */
  let neighbours = new Map<string, string[]>()
  /** Layout steps since `fit` was asked for, or `undefined` when it was not. */
  let ticksSinceFit: number | undefined
  let selected: string | undefined
  const textColour = cssColour(container, 'CanvasText')
  const background = cssColour(container, 'Canvas')
  const lineColour = withAlpha(textColour, 0.4)

  const view = new ForceGraph<ViewNode, ViewLink>(container)
    .width(container.clientWidth)
    .height(container.clientHeight)
    .nodeId('id')
    .cooldownTime(Infinity)
    .nodeRelSize(NODE_RADIUS)
    .maxZoom(MAX_ZOOM)
    .nodeLabel(() => '')
    .nodeCanvasObject((n, ctx, scale) => drawNode(n, ctx, scale))
    .nodePointerAreaPaint((n, colour, ctx) => {
      if (n.x === undefined || n.y === undefined) return
      ctx.fillStyle = colour
      ctx.beginPath()
      ctx.arc(n.x, n.y, NODE_RADIUS + 2, 0, 2 * Math.PI)
      ctx.fill()
    })
    .linkCurvature((l) =>
      l.entry.start === l.entry.end
        ? LOOP_SIZE + (loops.get(l.id) ?? 0) * LOOP_STEP
        : (curve.get(l.id) ?? 0),
    )
    .linkSelfCurveRotation((l) => loopRotation(l))
    .linkColor((l) => (l.id === selected ? textColour : lineColour))
    .linkWidth((l) => (l.id === selected ? 2 : 1))
    .linkLineDash((l) => (l.entry.virtual ? [4, 3] : null))
    .linkDirectionalArrowLength(5)
    .linkDirectionalArrowRelPos(1)
    .linkLabel(() => '')
    .linkCanvasObjectMode(() => 'after')
    .linkCanvasObject((l, ctx, scale) => drawLinkType(l, ctx, scale))
    .onEngineTick(() => {
      if (ticksSinceFit === undefined) return
      ticksSinceFit++
      if (FIT_AT_TICKS.includes(ticksSinceFit)) view.zoomToFit(300, 40)
      if (ticksSinceFit >= Math.max(...FIT_AT_TICKS)) ticksSinceFit = undefined
    })
    .onNodeDragEnd((n) => {
      // A dragged node stays where it was dropped.
      if (n.x !== undefined && n.y !== undefined) {
        n.fx = n.x
        n.fy = n.y
        reportPins()
      }
    })
    .onNodeClick((n) => events.onSelect(n.id))
    .onLinkClick((l) => events.onSelect(l.id))
    .onBackgroundClick(() => events.onSelect(undefined))
    .onNodeRightClick((n) => unpin(n.id))
  view.d3Force('link')?.['distance']?.(LINK_DISTANCE)
  view.d3Force('charge')?.['strength']?.(CHARGE)

  const resize = new ResizeObserver(() => {
    view.width(container.clientWidth).height(container.clientHeight)
  })
  resize.observe(container)

  function drawNode(n: ViewNode, ctx: CanvasRenderingContext2D, scale: number) {
    if (n.x === undefined || n.y === undefined) return
    const { node, virtual } = n.entry
    const [first, ...rest] = node.labels
    ctx.beginPath()
    ctx.arc(n.x, n.y, NODE_RADIUS, 0, 2 * Math.PI)
    if (virtual) {
      // Paler, but still hiding the relationships underneath.
      ctx.fillStyle = background
      ctx.fill()
      ctx.globalAlpha = 0.45
    }
    ctx.fillStyle = first === undefined ? '#848484' : labelColour(first)
    ctx.fill()
    ctx.globalAlpha = 1
    // One ring per further label.
    rest.forEach((label, i) => {
      ctx.beginPath()
      ctx.arc(n.x ?? 0, n.y ?? 0, NODE_RADIUS + 2 + i * 2.5, 0, 2 * Math.PI)
      ctx.strokeStyle = labelColour(label)
      ctx.lineWidth = 2
      ctx.stroke()
    })
    if (n.id === selected) {
      ctx.beginPath()
      ctx.arc(n.x, n.y, NODE_RADIUS + 4 + rest.length * 2.5, 0, 2 * Math.PI)
      ctx.strokeStyle = textColour
      ctx.lineWidth = 1.5
      ctx.stroke()
    }
    if (virtual) {
      ctx.beginPath()
      ctx.arc(n.x, n.y, NODE_RADIUS, 0, 2 * Math.PI)
      ctx.setLineDash([2, 2])
      ctx.strokeStyle = textColour
      ctx.lineWidth = 1
      ctx.stroke()
      ctx.setLineDash([])
    }
    if (scale < TEXT_MIN_SCALE) return
    ctx.font = '4px system-ui, sans-serif'
    ctx.fillStyle = textColour
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    ctx.fillText(nodeCaption(node), n.x, n.y + NODE_RADIUS + 2 + rest.length * 2.5)
  }

  function drawLinkType(l: ViewLink, ctx: CanvasRenderingContext2D, scale: number) {
    if (scale < TEXT_MIN_SCALE || !isPlaced(l.source) || !isPlaced(l.target)) return
    const loop = l.entry.start === l.entry.end
    const t = 0.5
    const p = curvePoint(l.source, l.target, controlPoints(l), t)
    let angle = 0
    if (!loop) {
      const ahead = curvePoint(l.source, l.target, controlPoints(l), t + 0.01)
      angle = Math.atan2(ahead.y - p.y, ahead.x - p.x)
      // Keep the text the right way up.
      if (angle > Math.PI / 2 || angle < -Math.PI / 2) angle += Math.PI
    }
    ctx.save()
    ctx.translate(p.x, p.y)
    ctx.rotate(angle)
    ctx.font = '3px system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const text = l.entry.relationship.type
    const width = ctx.measureText(text).width
    ctx.fillStyle = background
    ctx.fillRect(-width / 2 - 1, -2, width + 2, 4)
    ctx.fillStyle = textColour
    ctx.fillText(text, 0, 0)
    ctx.restore()
  }

  /**
   * force-graph draws a loop between the directions `rotation - 90°` and
   * `rotation`, so its middle is 45° behind the rotation. Loops point into
   * the widest gap between the node's other relationships.
   */
  function loopRotation(l: ViewLink): number {
    const centre = nodes.get(l.entry.start)
    if (centre?.x === undefined || centre.y === undefined) return 0
    const directions: number[] = []
    for (const key of neighbours.get(l.entry.start) ?? []) {
      const other = nodes.get(key)
      if (other?.x !== undefined && other.y !== undefined) {
        directions.push(Math.atan2(other.y - centre.y, other.x - centre.x))
      }
    }
    return (freeDirection(directions) * 180) / Math.PI + 45
  }

  function refresh() {
    const relationships = [...links.values()].map((l) => l.entry)
    curve = curvatures(relationships)
    loops = loopIndices(relationships)
    neighbours = new Map()
    for (const r of relationships) {
      if (r.start === r.end) continue
      neighbours.set(r.start, [...(neighbours.get(r.start) ?? []), r.end])
      neighbours.set(r.end, [...(neighbours.get(r.end) ?? []), r.start])
    }
    view.graphData({ nodes: [...nodes.values()], links: [...links.values()] })
    reportPins()
  }

  function reportPins() {
    events.onPinChange(new Set([...nodes.values()].filter((n) => n.fx !== undefined).map((n) => n.id)))
  }

  function unpin(key: string) {
    const n = nodes.get(key)
    if (n === undefined) return
    delete n.fx
    delete n.fy
    view.d3ReheatSimulation()
    reportPins()
  }

  function apply(change: GraphChange) {
    for (const key of change.removedRelationships) links.delete(key)
    for (const key of change.removedNodes) nodes.delete(key)
    for (const entry of change.addedNodes) {
      if (nodes.has(entry.key)) continue
      const node: ViewNode = { id: entry.key, entry }
      // Start next to an existing node it is connected to, if any.
      const anchor = change.addedRelationships
        .filter((r) => r.start !== r.end && (r.start === entry.key || r.end === entry.key))
        .map((r) => nodes.get(r.start === entry.key ? r.end : r.start))
        .find((n) => n?.x !== undefined)
      if (anchor?.x !== undefined && anchor.y !== undefined) {
        node.x = anchor.x + (Math.random() - 0.5) * NEW_NODE_SPREAD
        node.y = anchor.y + (Math.random() - 0.5) * NEW_NODE_SPREAD
      }
      nodes.set(entry.key, node)
    }
    for (const entry of change.addedRelationships) {
      if (!links.has(entry.key)) links.set(entry.key, { id: entry.key, entry, source: entry.start, target: entry.end })
    }
    refresh()
  }

  apply({
    addedNodes: [...graph.nodes.values()],
    addedRelationships: [...graph.relationships.values()],
    removedNodes: [],
    removedRelationships: [],
    unresolved: 0,
  })

  return {
    apply,
    select(key) {
      selected = key
    },
    unpin,
    fit() {
      ticksSinceFit = 0
    },
    destroy() {
      resize.disconnect()
      // force-graph's documented teardown.
      view['_destructor']()
      container.replaceChildren()
    },
  }
}
