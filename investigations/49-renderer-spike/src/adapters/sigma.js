// sigma.js v4 (WebGL) on a graphology multi directed graph, laid out by the
// ForceAtlas2 web-worker supervisor.
import Sigma from 'sigma'
import { layerFill, sdfCircle, pathLine, pathCurved, pathLoop, extremityArrow } from 'sigma/rendering'
import { MultiDirectedGraph } from 'graphology'
import FA2Layout from 'graphology-layout-forceatlas2/worker'
import { COLOURS } from '../data.js'

const NODE_SIZE = 14
const NO_COLOUR = 'rgba(0,0,0,0)'
const SELECTED = '#222222'

// Concentric rings, inside the disc's edge, in the colours of the second and
// third labels. A ring colour that is fully transparent leaves the fill showing.
const layerRings = {
  name: 'rings',
  uniforms: [],
  attributes: [
    { name: 'ring1', size: 4, type: WebGL2RenderingContext.UNSIGNED_BYTE, normalized: true, source: 'ring1' },
    { name: 'ring2', size: 4, type: WebGL2RenderingContext.UNSIGNED_BYTE, normalized: true, source: 'ring2' },
  ],
  glsl: /* glsl */ `
vec4 layer_rings(vec4 v_ring1, vec4 v_ring2) {
  float w = context.shapeHalfSize * 0.22;
  float depth = -context.sdf;
  if (v_ring1.a > 0.0 && depth < w) return v_ring1;
  if (v_ring2.a > 0.0 && depth >= w && depth < 2.0 * w) return v_ring2;
  return vec4(0.0);
}
`,
}

export async function create(container, { onSelect }) {
  const graph = new MultiDirectedGraph({ allowSelfLoops: true })
  const pins = new Map()
  let selected = null
  let wantRunning = true

  const renderer = new Sigma(graph, container, {
    primitives: {
      nodes: {
        shapes: [sdfCircle()],
        layers: [layerFill(), layerRings],
        variables: {
          ring1: { type: 'color', default: NO_COLOUR },
          ring2: { type: 'color', default: NO_COLOUR },
        },
      },
      edges: {
        paths: [pathLine(), pathCurved(), pathLoop()],
        extremities: [extremityArrow()],
      },
    },
    styles: {
      nodes: [
        {
          x: { attribute: 'x' },
          y: { attribute: 'y' },
          size: NODE_SIZE,
          color: { attribute: 'color' },
          label: { attribute: 'label' },
          labelPosition: 'below',
          labelSize: 12,
          labelColor: '#222',
          depth: 'nodes',
          backdropVisibility: 'hidden',
        },
        {
          whenState: 'isHighlighted',
          then: {
            depth: 'topNodes',
            labelVisibility: 'visible',
            backdropVisibility: 'visible',
            backdropColor: '#ffffff',
            backdropBorderColor: SELECTED,
            backdropBorderWidth: 2,
            backdropShadowBlur: 0,
            backdropPadding: 3,
            backdropArea: 'node',
          },
        },
      ],
      edges: [
        {
          size: 1.5,
          color: '#a5abb6',
          label: { attribute: 'label' },
          labelSize: 10,
          labelColor: '#555',
          labelPosition: 'over',
          head: 'arrow',
          path: 'straight',
          parallelPath: 'curved',
          selfLoopPath: 'loop',
          parallelSpread: 0.35,
          // Parallel self-loops: different directions as well as radii.
          loopAngle: (_a, state) => Math.PI / 4 + state.parallelIndex * (Math.PI / 2),
          depth: 'edges',
        },
        { whenState: 'isHighlighted', then: { color: SELECTED, size: 3, depth: 'topEdges', labelVisibility: 'visible', labelColor: SELECTED } },
      ],
    },
    settings: {
      // 1 graph unit = 1 CSS pixel at camera ratio 1; the camera does the framing.
      autoRescale: false,
      itemSizesReference: 'positions',
      zoomToSizeRatioFunction: (r) => r,
      renderEdgeLabels: true,
      enableEdgeEvents: true,
      enableNodeDrag: true,
      enableCameraRotation: false,
      // sigma treats any two clicks within this time as a double-click (and
      // zooms), wherever they land, so quick clicks on two items lose the
      // second. Shortened from the 300 ms default.
      doubleClickTimeout: 120,
      dragPositionToAttributes: (pos, node) => {
        pins.set(node, { x: pos.x, y: pos.y })
        return { x: pos.x, y: pos.y, fixed: true }
      },
    },
  })

  // The worker owns a copy of the positions and writes them back each
  // iteration; the reducer puts pinned nodes back where they were pinned, and
  // the supervisor copies that back into the worker's matrix.
  const layout = new FA2Layout(graph, {
    settings: {
      scalingRatio: 1500,
      strongGravityMode: true,
      gravity: 0.5,
      slowDown: 4,
      barnesHutOptimize: false,
    },
    outputReducer: (node, attr) => {
      const p = pins.get(node)
      if (p) {
        attr.x = p.x
        attr.y = p.y
      }
      return attr
    },
  })

  // The supervisor asks for the next iteration as soon as one arrives, and
  // each answer rewrites every node's attributes. Pace it to one iteration per
  // animation frame so the main thread is not flooded. Relies on the
  // supervisor's internal askForIterations method.
  const askNow = layout.askForIterations.bind(layout)
  let askSeq = 0
  layout.askForIterations = (withEdges) => {
    const seq = ++askSeq
    if (withEdges) return askNow(true)
    requestAnimationFrame(() => {
      if (seq === askSeq && layout.running) askNow(false)
    })
    return layout
  }

  const select = (sel) => {
    if (selected) {
      if (selected.kind === 'node' && graph.hasNode(selected.id)) renderer.setNodeState(selected.id, { isHighlighted: false })
      if (selected.kind === 'relationship' && graph.hasEdge(selected.id)) renderer.setEdgeState(selected.id, { isHighlighted: false })
    }
    selected = sel
    if (sel?.kind === 'node') renderer.setNodeState(sel.id, { isHighlighted: true })
    if (sel?.kind === 'relationship') renderer.setEdgeState(sel.id, { isHighlighted: true })
    onSelect(sel)
  }
  renderer.on('clickNode', ({ node }) => select({ kind: 'node', id: node }))
  renderer.on('clickEdge', ({ edge }) => select({ kind: 'relationship', id: edge }))
  renderer.on('clickStage', () => select(null))

  const syncLayout = () => {
    layout.settings.barnesHutOptimize = graph.order > 300
    if (wantRunning && graph.order > 0 && !layout.isRunning()) layout.start()
  }

  // Viewport point on a relationship's drawn path, mirroring the GLSL of
  // sigma's curved and loop paths at t = 0.5.
  function edgePoint(id) {
    const s = graph.source(id), t = graph.target(id)
    const sv = renderer.graphToViewport(graph.getNodeAttributes(s))
    const data = renderer.getEdgeDisplayData(id)
    if (s === t) {
      // pathLoop measures loopRadius in units of half the drawn node radius.
      const radius = renderer.scaleSize(renderer.getNodeDisplayData(s).size)
      const r = ((data.loopRadius ?? 4) * radius) / 2
      const a = data.loopAngle ?? Math.PI / 4
      // The GLSL works with y up; the viewport has y down.
      return { x: sv.x + r * Math.cos(a), y: sv.y - r * Math.sin(a) }
    }
    const tv = renderer.graphToViewport(graph.getNodeAttributes(t))
    const mid = { x: (sv.x + tv.x) / 2, y: (sv.y + tv.y) / 2 }
    const c = data.curvature ?? 0 // set by sigma only for spread parallel edges
    const dx = tv.x - sv.x, dy = tv.y - sv.y
    return { x: mid.x + 0.5 * c * dy, y: mid.y - 0.5 * c * dx }
  }

  // Draw a throwaway graph with every path, ring and label kind once, so
  // shader compilation (seconds under software WebGL) happens before use.
  const t0 = performance.now()
  const ascii = String.fromCharCode(...Array.from({ length: 95 }, (_, i) => 32 + i))
  graph.addNode('w1', { x: -50, y: 0, label: ascii, color: '#fff', ring1: '#000', ring2: '#000' })
  graph.addNode('w2', { x: 50, y: 0, label: ascii, color: '#fff' })
  graph.addDirectedEdgeWithKey('w12a', 'w1', 'w2', { label: ascii })
  graph.addDirectedEdgeWithKey('w12b', 'w1', 'w2', { label: ascii })
  graph.addDirectedEdgeWithKey('w11', 'w1', 'w1', { label: ascii })
  renderer.setNodeState('w1', { isHighlighted: true })
  renderer.setEdgeState('w11', { isHighlighted: true })
  renderer.refresh()
  // Wait for 2 s of steady frames: under software WebGL there is a one-off
  // stall of over a second, outside any JavaScript, shortly after the first
  // frames.
  await new Promise((resolve) => {
    let last = performance.now(), steadySince = last
    const tick = (now) => {
      if (now - last > 50) steadySince = now
      last = now
      if (now - steadySince > 2000 || now - t0 > 8000) resolve()
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  graph.clear()
  console.info(`sigma warm-up ${(performance.now() - t0).toFixed(0)} ms`)

  return {
    add({ nodes, rels }) {
      const neighbours = new Map()
      for (const r of rels) {
        if (!neighbours.has(r.start)) neighbours.set(r.start, [])
        if (!neighbours.has(r.end)) neighbours.set(r.end, [])
        neighbours.get(r.start).push(r.end)
        neighbours.get(r.end).push(r.start)
      }
      const spread = 40 * Math.sqrt(graph.order + nodes.length)
      for (const n of nodes) {
        if (graph.hasNode(n.id)) continue
        const near = (neighbours.get(n.id) ?? []).find((m) => graph.hasNode(m))
        let x, y
        if (near) {
          const p = graph.getNodeAttributes(near)
          const a = Math.random() * 2 * Math.PI
          x = p.x + 40 * Math.cos(a)
          y = p.y + 40 * Math.sin(a)
        } else {
          x = (Math.random() - 0.5) * spread
          y = (Math.random() - 0.5) * spread
        }
        const [first, second, third] = n.labels
        graph.addNode(n.id, {
          x,
          y,
          label: n.caption,
          color: COLOURS[first] ?? '#999',
          ring1: second ? COLOURS[second] ?? '#999' : NO_COLOUR,
          ring2: third ? COLOURS[third] ?? '#999' : NO_COLOUR,
          labels: n.labels,
        })
      }
      for (const r of rels) {
        if (graph.hasEdge(r.id)) continue
        graph.addDirectedEdgeWithKey(r.id, r.start, r.end, { label: r.type })
      }
      syncLayout()
    },
    remove(ids) {
      for (const id of ids) {
        if (!graph.hasNode(id)) continue
        if (selected?.kind === 'node' && selected.id === id) select(null)
        if (selected?.kind === 'relationship' && graph.hasEdge(selected.id) && graph.extremities(selected.id).includes(id)) select(null)
        pins.delete(id)
        graph.dropNode(id)
      }
    },
    positions() {
      const out = {}
      graph.forEachNode((id, a) => (out[id] = { x: a.x, y: a.y }))
      return out
    },
    pin(id, x, y) {
      pins.set(id, { x, y })
      graph.mergeNodeAttributes(id, { x, y, fixed: true })
    },
    isPinned: (id) => pins.has(id),
    screenPoint(kind, id) {
      if (kind === 'node') return graph.hasNode(id) ? renderer.graphToViewport(graph.getNodeAttributes(id)) : null
      return graph.hasEdge(id) ? edgePoint(id) : null
    },
    zoomBy(factor) {
      const camera = renderer.getCamera()
      camera.setState({ ratio: camera.ratio / factor })
    },
    panBy(dx, dy) {
      const { width, height } = renderer.getDimensions()
      const c = renderer.viewportToFramedGraph({ x: width / 2 - dx, y: height / 2 - dy })
      renderer.getCamera().setState({ x: c.x, y: c.y })
    },
    fit() {
      if (!graph.order) return
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
      graph.forEachNode((_id, a) => {
        x0 = Math.min(x0, a.x); x1 = Math.max(x1, a.x)
        y0 = Math.min(y0, a.y); y1 = Math.max(y1, a.y)
      })
      const { width, height } = renderer.getDimensions()
      const pad = 80
      const ratio = Math.max((x1 - x0) / (width - 2 * pad), (y1 - y0) / (height - 2 * pad), 0.05)
      const c = renderer.graphToFramedGraph({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 })
      renderer.getCamera().setState({ x: c.x, y: c.y, ratio, angle: 0 })
    },
    _sigma: renderer,
    setLayoutRunning(on) {
      wantRunning = on
      if (on) syncLayout()
      else layout.stop()
    },
  }
}
