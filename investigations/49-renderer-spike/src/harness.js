// Loads one adapter, chosen by ?r=<name>, and exposes window.spike for the
// Playwright checks in scripts/run.js.
//
// An adapter module exports create(container, { onSelect }) returning:
//   add({ nodes, rels })      add elements, keeping existing ones in place
//   remove(nodeIds)           remove nodes and their relationships
//   positions()               { id: { x, y } } in graph coordinates
//   pin(id, x, y)             fix a node at a graph position
//   isPinned(id)
//   screenPoint(kind, id)     a viewport point on that node or relationship
//   zoomBy(factor), panBy(dx, dy), fit()
//   setLayoutRunning(on)
// and calls onSelect({ kind, id }) or onSelect(null) on click. Nodes are
// drawn by custom code: a disc in the first label's colour, an outer ring
// segment per further label, and the caption; relationships show their type.
import * as data from './data.js'

const adapters = import.meta.glob('./adapters/*.js')
const name = new URLSearchParams(location.search).get('r')
const status = document.getElementById('status')

function measure(ms, perFrame) {
  return new Promise((resolve) => {
    const times = []
    const start = performance.now()
    let last = start
    const tick = (now) => {
      times.push(now - last)
      last = now
      if (perFrame) perFrame(times.length)
      if (now - start < ms) requestAnimationFrame(tick)
      else {
        times.shift()
        const sorted = [...times].sort((a, b) => a - b)
        resolve({
          fps: +(times.length / ((now - start) / 1000)).toFixed(1),
          p95FrameMs: +sorted[Math.floor(sorted.length * 0.95)]?.toFixed(1),
          maxFrameMs: +sorted[sorted.length - 1]?.toFixed(1),
        })
      }
    }
    requestAnimationFrame(tick)
  })
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))

const mod = await adapters[`./adapters/${name}.js`]()
const spike = {
  name,
  data,
  selected: undefined,
  measure,
  nextFrame,
  async timedAdd(graph) {
    const t0 = performance.now()
    await spike.adapter.add(graph)
    await nextFrame()
    return +(performance.now() - t0).toFixed(1)
  },
}
spike.adapter = await mod.create(document.getElementById('graph'), {
  onSelect: (sel) => {
    spike.selected = sel
    status.textContent = sel ? `${sel.kind} ${sel.id}` : ''
  },
})
window.spike = spike
document.body.dataset.ready = '1'

// Manual mode for trying an adapter in a real browser:
//   ?r=<adapter>&n=<nodes>&m=<relationships>, or ?r=<adapter>&fixture
// loads a graph and shows the frame rate. `g` or the + button adds 20 nodes;
// `x` or the − button removes 20.
const params = new URLSearchParams(location.search)
if (params.has('fixture') || params.has('n')) {
  const graph = params.has('fixture') ? data.fixture() : data.random(+params.get('n'), +(params.get('m') ?? params.get('n') * 2), 3)
  await spike.adapter.add(graph)
  const ids = graph.nodes.map((n) => n.id)
  let round = 0
  const grow = () => {
    const more = data.growth(ids, 20, 10 + round, `g${round++}_`)
    ids.push(...more.nodes.map((n) => n.id))
    spike.adapter.add(more)
  }
  const shrink = () => spike.adapter.remove(ids.splice(-20))
  addEventListener('keydown', (e) => {
    if (e.key === 'g') grow()
    else if (e.key === 'x') shrink()
  })
  for (const [text, action, left] of [['+', grow, 8], ['−', shrink, 56]]) {
    const button = document.createElement('button')
    button.textContent = text
    button.style.cssText = `position:absolute;left:${left}px;top:8px;width:40px;height:40px;font-size:20px`
    button.onclick = action
    document.body.append(button)
  }
  setTimeout(() => spike.adapter.fit(), 2000)
  const meter = document.createElement('div')
  meter.style.cssText = 'position:absolute;right:8px;top:8px;font:12px monospace;background:#fffc;padding:2px 4px'
  document.body.append(meter)
  const loop = async () => {
    const r = await measure(1000)
    meter.textContent = `${name} ${graph.nodes.length}/${graph.rels.length}: ${r.fps} fps, p95 ${r.p95FrameMs} ms`
    loop()
  }
  loop()
}
