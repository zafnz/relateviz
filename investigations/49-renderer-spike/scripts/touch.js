// Touch checks under phone emulation (412×915 CSS pixels, device pixel
// ratio 2.625): tap to select, one-finger drag of a node, two-finger pinch,
// and frame rates at 500/1000. Writes evidence/touch.json.
//
//   npm run build && timeout 900 node scripts/touch.js [adapter ...]
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { chromium } from 'playwright'

const ALL = ['force-graph', 'vis-network', 'cytoscape', 'sigma']
const adapters = process.argv.slice(2).length ? process.argv.slice(2) : ALL
const PORT = Number(process.env.PORT ?? 4948)
const BASE = `http://127.0.0.1:${PORT}/`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const server = spawn('node_modules/.bin/vite', ['preview', '--bypass-lock', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { stdio: 'ignore' })
for (let i = 0; ; i++) {
  try { if ((await fetch(BASE)).ok) break } catch {}
  if (i > 50) throw new Error('preview server did not start')
  await sleep(200)
}
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-accelerated-2d-canvas'] })

async function touch(cdp, type, points) {
  await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) })
}

async function check(name) {
  const context = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  const cdp = await context.newCDPSession(page)
  await page.goto(`${BASE}?r=${name}`)
  await page.waitForSelector('body[data-ready="1"]', { timeout: 20000 })
  await page.evaluate(() => spike.adapter.add(spike.data.fixture()))
  await sleep(4000)
  await page.evaluate(() => spike.adapter.fit())
  await sleep(1000)
  await page.screenshot({ path: `evidence/${name}-touch.png` })
  const r = { tap: {} }

  const fx = await page.evaluate(() => spike.data.fixture())
  for (const [kind, id] of [...fx.nodes.map((n) => ['node', n.id]), ...fx.rels.map((e) => ['relationship', e.id])]) {
    const p = await page.evaluate(([k, i]) => spike.adapter.screenPoint(k, i), [kind, id])
    await page.evaluate(() => (spike.selected = undefined))
    await page.touchscreen.tap(p.x, p.y)
    await sleep(400)
    const sel = await page.evaluate(() => spike.selected)
    r.tap[id] = sel && sel.kind === kind && sel.id === id ? 'ok' : `got ${JSON.stringify(sel)}`
  }

  const before = await page.evaluate(() => spike.adapter.positions().d)
  const p = await page.evaluate(() => spike.adapter.screenPoint('node', 'd'))
  await touch(cdp, 'touchStart', [[p.x, p.y]])
  for (let i = 1; i <= 15; i++) { await touch(cdp, 'touchMove', [[p.x - i * 4, p.y + i * 4]]); await sleep(16) }
  await touch(cdp, 'touchEnd', [])
  await sleep(500)
  const after = await page.evaluate(() => spike.adapter.positions().d)
  r.drag = { moved: Math.hypot(after.x - before.x, after.y - before.y) > 1, pinned: await page.evaluate(() => spike.adapter.isPinned('d')) }

  // Pinch out around the centre; zoom shows as a larger screen distance
  // between two nodes.
  const gap = async () => page.evaluate(() => {
    const a = spike.adapter.screenPoint('node', 'a'), b = spike.adapter.screenPoint('node', 'e')
    return Math.hypot(a.x - b.x, a.y - b.y)
  })
  const g0 = await gap()
  await touch(cdp, 'touchStart', [[180, 450], [230, 450]])
  for (let i = 1; i <= 15; i++) { await touch(cdp, 'touchMove', [[180 - i * 6, 450], [230 + i * 6, 450]]); await sleep(16) }
  await touch(cdp, 'touchEnd', [])
  await sleep(500)
  r.pinchZoom = +((await gap()) / g0).toFixed(2)

  await page.evaluate(() => spike.adapter.remove(Object.keys(spike.adapter.positions())))
  await page.evaluate(() => spike.adapter.add(spike.data.random(500, 1000, 3)))
  r.fps500 = await page.evaluate(() => spike.measure(5000))
  r.errors = errors
  await context.close()
  return r
}

const out = {}
try {
  for (const name of adapters) {
    try { out[name] = await Promise.race([check(name), sleep(120000).then(() => { throw new Error('timed out') })]) }
    catch (e) { out[name] = { failed: String(e) } }
    console.log(name, JSON.stringify(out[name]))
  }
} finally {
  writeFileSync('evidence/touch.json', JSON.stringify(out, null, 2) + '\n')
  await browser.close()
  server.kill()
}
