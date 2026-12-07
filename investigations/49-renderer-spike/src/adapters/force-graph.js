// force-graph: d3-force simulation drawn on a 2D canvas.
import ForceGraph from 'force-graph'
import { curvatures, drawNode, R } from './common.js'

function bezierPoint(s, e, cp, t) {
  if (!cp) return { x: s.x + (e.x - s.x) * t, y: s.y + (e.y - s.y) * t }
  const u = 1 - t
  if (cp.length === 2)
    return { x: u * u * s.x + 2 * u * t * cp[0] + t * t * e.x, y: u * u * s.y + 2 * u * t * cp[1] + t * t * e.y }
  return {
    x: u * u * u * s.x + 3 * u * u * t * cp[0] + 3 * u * t * t * cp[2] + t * t * t * e.x,
    y: u * u * u * s.y + 3 * u * u * t * cp[1] + 3 * u * t * t * cp[3] + t * t * t * e.y,
  }
}

export function create(container, { onSelect }) {
  const nodes = new Map()
  const links = new Map()
  let selected = null
  let curv = new Map()
  const loops = new Map()

  const graph = new ForceGraph(container)
    .width(container.clientWidth)
    .height(container.clientHeight)
    .nodeId('id')
    .linkSource('source')
    .linkTarget('target')
    .cooldownTime(Infinity)
    .cooldownTicks(Infinity)
    .nodeRelSize(R)
    .nodeCanvasObject((n, ctx, scale) => drawNode(ctx, n, n.x, n.y, scale, selected?.id === n.id))
    .nodePointerAreaPaint((n, colour, ctx) => {
      ctx.fillStyle = colour
      ctx.beginPath()
      ctx.arc(n.x, n.y, R + 2, 0, 2 * Math.PI)
      ctx.fill()
    })
    .linkCurvature((l) => curv.get(l.id) ?? 0)
    // Fixed orientation per loop; it does not avoid neighbouring nodes.
    .linkSelfCurveRotation((l) => (loops.get(l.id) ?? 0) * 90)
    .linkColor((l) => (selected?.id === l.id ? '#222' : '#aaa'))
    .linkWidth((l) => (selected?.id === l.id ? 2.5 : 1))
    .linkDirectionalArrowLength(5)
    .linkDirectionalArrowRelPos(1)
    .linkHoverPrecision(6)
    .linkCanvasObjectMode(() => 'after')
    .linkCanvasObject((l, ctx, scale) => {
      if (scale < 0.8 || !l.source.x) return
      const p = bezierPoint(l.source, l.target, l.__controlPoints, 0.5)
      ctx.font = '4px system-ui, sans-serif'
      ctx.fillStyle = '#555'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(l.type, p.x, p.y)
    })
    .onNodeClick((n) => select({ kind: 'node', id: n.id }))
    .onLinkClick((l) => select({ kind: 'relationship', id: l.id }))
    .onBackgroundClick(() => select(null))
    .onNodeDragEnd((n) => {
      n.fx = n.x
      n.fy = n.y
    })

  // The same force settings as the Cytoscape adapter's d3-force simulation.
  graph.d3Force('link').distance(60)
  graph.d3Force('charge').strength(-120)

  function select(sel) {
    selected = sel
    onSelect(sel)
  }

  function refresh() {
    const rels = [...links.values()].map((l) => ({ id: l.id, start: l.start, end: l.end }))
    curv = curvatures(rels)
    const perNode = new Map()
    for (const r of rels)
      if (r.start === r.end) {
        loops.set(r.id, perNode.get(r.start) ?? 0)
        perNode.set(r.start, loops.get(r.id) + 1)
      }
    graph.graphData({ nodes: [...nodes.values()], links: [...links.values()] })
  }

  return {
    add({ nodes: ns, rels }) {
      for (const n of ns) {
        if (nodes.has(n.id)) continue
        const node = { ...n }
        // Start a new node next to a node it connects to, if there is one.
        const r = rels.find((r) => (r.start === n.id && nodes.has(r.end)) || (r.end === n.id && nodes.has(r.start)))
        const anchor = r && nodes.get(r.start === n.id ? r.end : r.start)
        if (anchor?.x !== undefined) {
          node.x = anchor.x + (Math.random() - 0.5) * 30
          node.y = anchor.y + (Math.random() - 0.5) * 30
        }
        nodes.set(n.id, node)
      }
      for (const r of rels) if (!links.has(r.id)) links.set(r.id, { ...r, source: r.start, target: r.end })
      refresh()
    },
    remove(ids) {
      const gone = new Set(ids)
      ids.forEach((id) => nodes.delete(id))
      for (const [id, l] of links) if (gone.has(l.start) || gone.has(l.end)) links.delete(id)
      refresh()
    },
    positions() {
      return Object.fromEntries([...nodes.values()].map((n) => [n.id, { x: n.x, y: n.y }]))
    },
    pin(id, x, y) {
      const n = nodes.get(id)
      n.fx = n.x = x
      n.fy = n.y = y
      graph.d3ReheatSimulation()
    },
    isPinned(id) {
      return nodes.get(id)?.fx !== undefined
    },
    screenPoint(kind, id) {
      if (kind === 'node') {
        const n = nodes.get(id)
        return graph.graph2ScreenCoords(n.x, n.y)
      }
      const l = links.get(id)
      return graph.graph2ScreenCoords(...Object.values(bezierPoint(l.source, l.target, l.__controlPoints, 0.5)))
    },
    zoomBy(f) {
      graph.zoom(graph.zoom() * f)
    },
    panBy(dx, dy) {
      const c = graph.screen2GraphCoords(container.clientWidth / 2 + dx, container.clientHeight / 2 + dy)
      graph.centerAt(c.x, c.y)
    },
    fit() {
      graph.zoomToFit(0, 40)
    },
    setLayoutRunning(on) {
      graph.cooldownTicks(on ? Infinity : 0)
      if (on) graph.d3ReheatSimulation()
    },
  }
}
