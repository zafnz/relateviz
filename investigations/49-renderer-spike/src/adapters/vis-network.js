// vis-network: its own physics (Barnes-Hut) drawn on a 2D canvas.
import { DataSet, Network } from 'vis-network/standalone'
import { curvatures, drawNode, R } from './common.js'

export function create(container, { onSelect }) {
  const nodes = new DataSet()
  const edges = new DataSet()
  const meta = new Map()
  const rels = new Map()

  const network = new Network(
    container,
    { nodes, edges },
    {
      autoResize: true,
      physics: { solver: 'barnesHut', stabilization: false },
      interaction: { hover: false, selectConnectedEdges: false },
      nodes: {
        shape: 'custom',
        ctxRenderer: ({ ctx, id, x, y, state }) => ({
          drawNode() {
            drawNode(ctx, meta.get(id), x, y, network.getScale(), state.selected)
          },
          nodeDimensions: { width: 2 * R, height: 2 * R },
        }),
      },
      edges: {
        arrows: 'to',
        color: { color: '#aaa', highlight: '#222' },
        font: { size: 8, color: '#555', strokeWidth: 2, align: 'middle' },
        selectionWidth: 1.5,
      },
    },
  )
  network.on('click', (p) => {
    if (p.nodes.length) onSelect({ kind: 'node', id: p.nodes[0] })
    else if (p.edges.length) onSelect({ kind: 'relationship', id: p.edges[0] })
    else onSelect(null)
  })
  network.on('dragEnd', (p) => {
    for (const id of p.nodes) {
      const pos = network.getPosition(id)
      nodes.update({ id, ...pos, fixed: true })
    }
  })

  function edgeStyles() {
    const curv = curvatures([...rels.values()])
    const loopIndex = new Map()
    return [...rels.values()].map((r) => {
      if (r.start === r.end) {
        const i = loopIndex.get(r.start) ?? 0
        loopIndex.set(r.start, i + 1)
        return { id: r.id, selfReference: { size: 14 + i * 8, angle: Math.PI / 4 + i * 1.2 } }
      }
      const c = curv.get(r.id)
      return { id: r.id, smooth: c ? { enabled: true, type: c > 0 ? 'curvedCCW' : 'curvedCW', roundness: Math.abs(c) } : false }
    })
  }

  return {
    add({ nodes: ns, rels: rs }) {
      const known = network.getPositions()
      const fresh = []
      for (const n of ns) {
        if (meta.has(n.id)) continue
        meta.set(n.id, n)
        const r = rs.find((r) => (r.start === n.id && known[r.end]) || (r.end === n.id && known[r.start]))
        const anchor = r && known[r.start === n.id ? r.end : r.start]
        fresh.push(anchor ? { id: n.id, x: anchor.x + (Math.random() - 0.5) * 30, y: anchor.y + (Math.random() - 0.5) * 30 } : { id: n.id })
      }
      nodes.add(fresh)
      const newRels = rs.filter((r) => !rels.has(r.id))
      newRels.forEach((r) => rels.set(r.id, r))
      edges.add(newRels.map((r) => ({ id: r.id, from: r.start, to: r.end, label: r.type })))
      edges.update(edgeStyles())
    },
    remove(ids) {
      const gone = new Set(ids)
      const dead = [...rels.values()].filter((r) => gone.has(r.start) || gone.has(r.end)).map((r) => r.id)
      dead.forEach((id) => rels.delete(id))
      edges.remove(dead)
      ids.forEach((id) => meta.delete(id))
      nodes.remove(ids)
    },
    positions() {
      return network.getPositions()
    },
    pin(id, x, y) {
      nodes.update({ id, x, y, fixed: true })
    },
    isPinned(id) {
      const f = nodes.get(id)?.fixed
      return f === true || (f && f.x && f.y) || false
    },
    screenPoint(kind, id) {
      if (kind === 'node') return network.canvasToDOM(network.getPosition(id))
      // Internal API: the drawn edge's geometry.
      const edge = network.body.edges[id]
      const p = edge.edgeType.getPoint(edge.from === edge.to ? 0.25 : 0.5)
      return network.canvasToDOM(p)
    },
    zoomBy(f) {
      network.moveTo({ scale: network.getScale() * f })
    },
    panBy(dx, dy) {
      const p = network.getViewPosition()
      const s = network.getScale()
      network.moveTo({ position: { x: p.x + dx / s, y: p.y + dy / s } })
    },
    fit() {
      network.fit({ animation: false })
    },
    setLayoutRunning(on) {
      network.setOptions({ physics: { enabled: on } })
    },
  }
}
