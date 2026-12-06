// Runs the spike checks for each adapter against the production build and
// writes evidence/<adapter>.json and evidence/<adapter>-*.png.
//
//   npm run build && timeout 1800 node scripts/run.js [adapter ...]
//
// PORT (default 4949) and OUT_DIR (default dist) let two runs proceed side
// by side: build with `npx vite build --outDir <dir>`.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright'

const ALL = ['vis-network', 'cytoscape', 'sigma', 'force-graph']
const adapters = process.argv.slice(2).length ? process.argv.slice(2) : ALL
const PORT = Number(process.env.PORT ?? 4949)
const OUT_DIR = process.env.OUT_DIR ?? 'dist'
const BASE = `http://127.0.0.1:${PORT}/`
const SIZES = [
  [100, 200],
  [500, 1000],
  [2000, 5000],
]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const server = spawn('node_modules/.bin/vite', ['preview', '--bypass-lock', '--outDir', OUT_DIR, '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
  stdio: 'ignore',
})
for (let i = 0; ; i++) {
  try {
    if ((await fetch(BASE)).ok) break
  } catch {}
  if (i > 50) throw new Error('preview server did not start')
  await sleep(200)
}

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-accelerated-2d-canvas'] })
mkdirSync('evidence', { recursive: true })
const environment = { chromium: browser.version(), cpus: (await import('node:os')).cpus().length, note: 'headless; software WebGL (SwiftShader) and software 2D canvas' }

async function open(name) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto(`${BASE}?r=${name}`)
  await page.waitForSelector('body[data-ready="1"]', { timeout: 20000 })
  return { page, errors }
}

const withTimeout = (p, ms, what) =>
  Promise.race([p, sleep(ms).then(() => { throw new Error(`timed out: ${what}`) })])

async function features(name) {
  const { page, errors } = await open(name)
  const r = {}
  await page.evaluate(() => spike.adapter.add(spike.data.fixture()))
  await sleep(4000)
  await page.evaluate(() => spike.adapter.fit())
  await sleep(1000)
  await page.screenshot({ path: `evidence/${name}-fixture.png` })

  const fx = await page.evaluate(() => spike.data.fixture())
  r.select = {}
  const items = [...fx.nodes.map((n) => ['node', n.id]), ...fx.rels.map((e) => ['relationship', e.id])]
  for (const [kind, id] of items) {
    const p = await page.evaluate(([k, i]) => spike.adapter.screenPoint(k, i), [kind, id])
    if (!p) { r.select[id] = 'no point'; continue }
    await page.evaluate(() => (spike.selected = undefined))
    await page.mouse.click(p.x, p.y)
    await sleep(150)
    const sel = await page.evaluate(() => spike.selected)
    r.select[id] = sel && sel.kind === kind && sel.id === id ? 'ok' : `got ${JSON.stringify(sel)}`
  }

  const before = await page.evaluate(() => spike.adapter.positions().d)
  const p = await page.evaluate(() => spike.adapter.screenPoint('node', 'd'))
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
  for (let i = 1; i <= 15; i++) await page.mouse.move(p.x + i * 8, p.y + i * 4)
  await page.mouse.up()
  await sleep(500)
  const afterDrag = await page.evaluate(() => spike.adapter.positions().d)
  await sleep(2000)
  const later = await page.evaluate(() => spike.adapter.positions().d)
  r.drag = {
    moved: Math.hypot(afterDrag.x - before.x, afterDrag.y - before.y) > 1,
    pinnedAfterDrag: await page.evaluate(() => spike.adapter.isPinned('d')),
    stayed: Math.hypot(later.x - afterDrag.x, later.y - afterDrag.y) < 0.5,
  }

  const a0 = await page.evaluate(() => {
    const q = spike.adapter.positions().a
    spike.adapter.pin('a', q.x + 50, q.y + 50)
    return { x: q.x + 50, y: q.y + 50 }
  })
  await sleep(2000)
  const a1 = await page.evaluate(() => spike.adapter.positions().a)
  r.pin = Math.hypot(a1.x - a0.x, a1.y - a0.y) < 0.5

  await page.evaluate(() => spike.adapter.remove(['e', 'g']))
  await sleep(300)
  r.remove = await page.evaluate(() => !('e' in spike.adapter.positions()) && !('g' in spike.adapter.positions()))
  r.errors = errors
  await page.close()
  return r
}

function displacement(p0, p1, ids) {
  const xs = ids.map((i) => p0[i].x), ys = ids.map((i) => p0[i].y)
  const diag = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) || 1
  const d = ids.map((i) => Math.hypot(p1[i].x - p0[i].x, p1[i].y - p0[i].y) / diag).sort((a, b) => a - b)
  return { median: +d[Math.floor(d.length / 2)].toFixed(4), p90: +d[Math.floor(d.length * 0.9)].toFixed(4) }
}

async function incremental(name) {
  const { page, errors } = await open(name)
  await page.evaluate(() => spike.adapter.add(spike.data.random(200, 400, 7)))
  await sleep(8000)
  const p0 = await page.evaluate(() => spike.adapter.positions())
  await sleep(3000)
  const p0b = await page.evaluate(() => spike.adapter.positions())
  const ids = Object.keys(p0)
  await page.evaluate((ids) => spike.adapter.add(spike.data.growth(ids, 20)), ids)
  await sleep(3000)
  const p1 = await page.evaluate(() => spike.adapter.positions())
  const r = { idleDrift: displacement(p0, p0b, ids), afterAdd: displacement(p0b, p1, ids), errors }
  await page.screenshot({ path: `evidence/${name}-incremental.png` })
  await page.close()
  return r
}

async function performance(name, [n, m]) {
  const { page, errors } = await open(name)
  const r = {}
  r.addMs = await page.evaluate(([n, m]) => spike.timedAdd(spike.data.random(n, m, 3)), [n, m])
  r.duringLayout = await page.evaluate(() => spike.measure(5000))
  await page.evaluate(() => { spike.adapter.setLayoutRunning(false); spike.adapter.fit() })
  await sleep(1000)
  r.interacting = await page.evaluate(() =>
    spike.measure(3000, (i) => { spike.adapter.zoomBy(i % 40 < 20 ? 1.02 : 0.98); spike.adapter.panBy(3, 2) }),
  )
  if (n === 2000) await page.screenshot({ path: `evidence/${name}-${n}.png` })
  r.errors = errors
  await page.close()
  return r
}

try {
  for (const name of adapters) {
    const res = { }
    console.log(name)
    try { res.features = await withTimeout(features(name), 60000, 'features') } catch (e) { res.features = { failed: String(e) } }
    try { res.incremental = await withTimeout(incremental(name), 60000, 'incremental') } catch (e) { res.incremental = { failed: String(e) } }
    res.performance = {}
    for (const size of SIZES) {
      try { res.performance[`${size[0]}/${size[1]}`] = await withTimeout(performance(name, size), 90000, 'performance') } catch (e) { res.performance[`${size[0]}/${size[1]}`] = { failed: String(e) } }
    }
    console.log(JSON.stringify(res, null, 1))
    writeFileSync(`evidence/${name}.json`, JSON.stringify({ environment, ...res }, null, 2) + '\n')
  }
} finally {
  await browser.close()
  server.kill()
}
