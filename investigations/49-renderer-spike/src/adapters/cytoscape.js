// Cytoscape.js drawing, with a d3-force simulation driving node positions:
// Cytoscape's own layouts run to completion rather than continuously.
import cytoscape from 'cytoscape'
import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation } from 'd3-force'
import { COLOURS } from '../data.js'
import { R } from './common.js'

// Custom node drawing is limited to style properties and images, so the
// node is an SVG image: a disc plus a ring per further label.
function nodeImage(labels) {
  const [first, ...rest] = labels
  const size = 2 * (R + 3 + rest.length * 3)
  const c = size / 2
  const rings = rest
    .map((l, i) => `<circle cx="${c}" cy="${c}" r="${R + 2 + i * 3}" fill="none" stroke="${COLOURS[l]}" stroke-width="2.5"/>`)
    .join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${c}" cy="${c}" r="${R}" fill="${COLOURS[first]}"/>${rings}</svg>`
  return { image: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`, size }
}

export function create(container, { onSelect }, { webgl = false, plain = false } = {}) {
  const cy = cytoscape({
    container,
    renderer: { name: 'canvas', webgl },
    style: [
      {
        selector: 'node',
        style: {
          width: 'data(size)',
          height: 'data(size)',
          'background-opacity': 0,
          'background-image': 'data(image)',
          'background-fit': 'contain',
          label: 'data(caption)',
          'font-size': 8,
          'text-valign': 'bottom',
          'text-margin-y': 2,
        },
      },
      // Variant for the WebGL renderer: plain colours, no image.
      ...(plain ? [{ selector: 'node', style: { 'background-image': 'none', 'background-opacity': 1, 'background-color': 'data(colour)' } }] : []),
      { selector: 'node:selected', style: { 'border-width': 1.5, 'border-color': '#222' } },
      {
        selector: 'edge',
        style: {
          'curve-style': 'bezier',
          'control-point-step-size': 20,
          'target-arrow-shape': 'triangle',
          'arrow-scale': 0.6,
          width: 1,
          'line-color': '#aaa',
          'target-arrow-color': '#aaa',
          label: 'data(type)',
          'font-size': 6,
          color: '#555',
          'text-rotation': 'autorotate',
          'text-background-color': '#fff',
          'text-background-opacity': 1,
        },
      },
      { selector: 'edge:selected', style: { width: 2.5, 'line-color': '#222', 'target-arrow-color': '#222' } },
    ],
    minZoom: 0.05,
    maxZoom: 10,
    wheelSensitivity: 0.3,
  })

  const sim = forceSimulation([])
    .force('charge', forceManyBody().strength(-120))
    .force('link', forceLink([]).id((d) => d.id).distance(60))
    .force('collide', forceCollide(R + 4))
    .force('center', forceCenter(0, 0).strength(0.05))
    .alphaDecay(0.02)
  const simNodes = new Map()
  const elements = new Map()
  let running = true
  sim.on('tick', () => {
    cy.batch(() => {
      for (const n of simNodes.values()) {
        const el = elements.get(n.id)
        if (!el.grabbed()) el.position({ x: n.x, y: n.y })
      }
    })
  })

  cy.on('tap', (e) => {
    if (e.target === cy) onSelect(null)
    else onSelect({ kind: e.target.isNode() ? 'node' : 'relationship', id: e.target.id() })
  })
  cy.on('drag', 'node', (e) => {
    const n = simNodes.get(e.target.id())
    const p = e.target.position()
    n.fx = n.x = p.x
    n.fy = n.y = p.y
    if (running) sim.alpha(Math.max(sim.alpha(), 0.1)).restart()
  })

  function relink() {
    sim.nodes([...simNodes.values()])
    sim.force('link').links(cy.edges().map((e) => ({ source: e.data('source'), target: e.data('target') })))
    if (running) sim.alpha(0.5).restart()
  }

  return {
    add({ nodes, rels }) {
      const fresh = nodes.filter((n) => !simNodes.has(n.id))
      const els = []
      for (const n of fresh) {
        const r = rels.find((r) => (r.start === n.id && simNodes.has(r.end)) || (r.end === n.id && simNodes.has(r.start)))
        const anchor = r && simNodes.get(r.start === n.id ? r.end : r.start)
        const sn = anchor
          ? { id: n.id, x: anchor.x + (Math.random() - 0.5) * 30, y: anchor.y + (Math.random() - 0.5) * 30 }
          : { id: n.id }
        simNodes.set(n.id, sn)
        els.push({ group: 'nodes', data: { ...n, ...nodeImage(n.labels), colour: COLOURS[n.labels[0]] }, position: { x: sn.x ?? 0, y: sn.y ?? 0 } })
      }
      for (const r of rels)
        if (cy.getElementById(r.id).empty()) els.push({ group: 'edges', data: { id: r.id, source: r.start, target: r.end, type: r.type } })
      cy.add(els).nodes().forEach((el) => elements.set(el.id(), el))
      relink()
    },
    remove(ids) {
      ids.forEach((id) => {
        cy.getElementById(id).remove()
        simNodes.delete(id)
        elements.delete(id)
      })
      relink()
    },
    positions() {
      return Object.fromEntries(cy.nodes().map((n) => [n.id(), { ...n.position() }]))
    },
    pin(id, x, y) {
      const n = simNodes.get(id)
      n.fx = n.x = x
      n.fy = n.y = y
      elements.get(id).position({ x, y })
    },
    isPinned(id) {
      return simNodes.get(id)?.fx !== undefined
    },
    screenPoint(kind, id) {
      const el = cy.getElementById(id)
      return kind === 'node' ? el.renderedPosition() : el.renderedMidpoint()
    },
    zoomBy(f) {
      cy.zoom({ level: cy.zoom() * f, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } })
    },
    panBy(dx, dy) {
      cy.panBy({ x: -dx, y: -dy })
    },
    fit() {
      cy.fit(undefined, 40)
    },
    setLayoutRunning(on) {
      running = on
      if (on) sim.alpha(0.3).restart()
      else sim.stop()
    },
  }
}
