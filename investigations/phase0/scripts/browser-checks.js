#!/usr/bin/env node
// Phase 0 integration checks. Starts reference servers and relateviz against
// fresh copies of the fixture stores, drives the test page in headless
// Chromium, prints one line per check and writes evidence/<scenario>.json.
//
// Requires Playwright with Chromium, which is not a project dependency:
// install it anywhere and point NODE_PATH at its node_modules.
//
//   node scripts/browser-checks.js [scenario ...]
//
// Environment: RELATE (reference CLI), RELATEVIZ (prototype binary).
'use strict';

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const WORK = path.join(ROOT, 'phase0-work', 'checks');
const EVIDENCE = path.join(ROOT, 'evidence');
const COMMON = spawnSync('git', ['-C', ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir']).stdout.toString().trim();
const RELATE = process.env.RELATE || path.join(COMMON, '..', 'bin', 'linux', 'relate');
const RELATEVIZ = process.env.RELATEVIZ || path.join(process.env.CARGO_TARGET_DIR || path.join(ROOT, 'target'), 'debug', 'relateviz-phase0');
const AUTH = { user: 'phase0', password: 'phase0-test-only' };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Processes and stores.

const children = new Set();
process.on('exit', () => { for (const c of children) c.kill('SIGKILL'); });

let copies = 0;
function freshStore(source = 'reference.rl') {
  const target = path.join(WORK, `${copies++}-${source}`);
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(path.join(ROOT, 'phase0-work', source), target, { recursive: true });
  return target;
}

async function waitFor(fn, ms = 15000) {
  const deadline = Date.now() + ms;
  for (;;) {
    try { if (await fn()) return; } catch (_) { /* retry */ }
    if (Date.now() > deadline) throw new Error('timed out');
    await sleep(100);
  }
}

const httpUp = (port) => new Promise((resolve) => http.get({ host: '127.0.0.1', port, path: '/' }, (r) => { r.resume(); resolve(true); }).on('error', () => resolve(false)));
const portFree = (port) => new Promise((resolve) => { const s = net.createServer().once('error', () => resolve(false)).once('listening', () => s.close(() => resolve(true))).listen(port, '127.0.0.1'); });

async function referenceServer(store, { http: httpPort = 7474, bolt = 7687, preview = true } = {}) {
  await waitFor(() => portFree(httpPort));
  const env = { ...process.env };
  if (preview) env.RELATE_PREVIEW = 'ontology'; else delete env.RELATE_PREVIEW;
  const proc = spawn(RELATE, ['serve', '--database', store, '--http', String(httpPort), '--bolt', String(bolt), '--auth', `${AUTH.user}:${AUTH.password}`], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(proc);
  await waitFor(() => httpUp(httpPort));
  return { proc, stop: () => stop(proc) };
}

/** Start relateviz; resolves once it prints its UI URL. */
async function relateviz(args, { env = {}, cwd = WORK } = {}) {
  const proc = spawn(RELATEVIZ, [...args, '--no-browser'], { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(proc);
  const output = [];
  const url = await new Promise((resolve, reject) => {
    const onData = (chunk) => {
      output.push(...chunk.toString().split('\n').filter(Boolean));
      const line = output.find((l) => l.startsWith('RelateViz UI: '));
      if (line) resolve(line.slice('RelateViz UI: '.length));
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', (c) => output.push(...c.toString().split('\n').filter(Boolean)));
    proc.on('exit', (code) => reject(new Error(`relateviz exited ${code}: ${output.join(' | ')}`)));
  });
  proc.removeAllListeners('exit');
  const exited = new Promise((resolve) => proc.on('exit', (code, signal) => resolve({ code, signal, at: Date.now() })));
  return { proc, url, output, exited, stop: () => stop(proc) };
}

async function stop(proc, signal = 'SIGINT') {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const done = new Promise((resolve) => proc.once('exit', resolve));
  proc.kill(signal);
  await Promise.race([done, sleep(5000).then(() => proc.kill('SIGKILL'))]);
  children.delete(proc);
}

/** Minimal static file server for the independent-frontend mode. */
function staticServer(port = 8000) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' };
  const server = http.createServer((req, res) => {
    let file = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${port}/web/`, stop: () => new Promise((r) => server.close(r)) })));
}

// ---------------------------------------------------------------------------
// Browser.

let browser;
/** Open `url` in a new browser profile, or as another tab of `context`. */
async function openPage(url, { credentials, context: shared } = {}) {
  const context = shared || await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const requests = [];
  page.on('request', (r) => requests.push(`${r.method()} ${r.url()}`));
  page.on('websocket', (ws) => requests.push(`WS ${ws.url()}`));
  await page.goto(url);
  await page.waitForSelector('body[data-ready=true]');
  if (credentials) {
    await page.fill('#user', credentials.user);
    await page.fill('#password', credentials.password);
  }
  return { page, context, requests };
}

/** Run window.phase0.app.<fn>(...args) in the page, returning plain JSON. */
async function call(page, fn, ...args) {
  return page.evaluate(async ([f, a]) => JSON.parse(window.phase0.stringify(await window.phase0.app[f](...a))), [fn, args]);
}

const suite = (page, name, transport, ...args) => call(page, 'runSuite', name, transport, ...args);

// ---------------------------------------------------------------------------
// Results.

const results = [];
// Failures that match documented Relate behaviour, reported as LIMIT rather
// than hidden. Keyed by scenario, test ID and transport.
const DOCUMENTED_LIMITS = {
  'direct T04-rollback http': 'Cross-origin preflight allows GET, POST, OPTIONS only, so a browser cannot send the DELETE rollback (Relate HTTP spec, CORS section). The transaction expires after the idle timeout instead.',
};
function record(scenario, items, mode) {
  for (const item of [].concat(items)) {
    const limit = item.status === 'FAIL' && DOCUMENTED_LIMITS[`${scenario} ${item.id} ${item.transport}`];
    const r = limit ? { ...item, status: 'LIMIT', limit } : item;
    results.push({ scenario, mode, ...r });
    console.log(`${r.status.padEnd(7)} ${r.id.padEnd(22)} ${(r.transport || '').padEnd(10)} ${mode}${r.status === 'FAIL' ? '  ' + JSON.stringify(r.evidence).slice(0, 300) : ''}`);
  }
}
const result = (id, transport, ok, evidence) => ({ id, transport, status: ok ? 'PASS' : 'FAIL', evidence });

// ---------------------------------------------------------------------------
// Scenarios.

const scenarios = {
  /** T01–T03 and read-only suites through a static page, direct to Relate. */
  async direct() {
    const ref = await referenceServer(freshStore());
    const plainRef = await referenceServer(freshStore(), { http: 7475, bolt: 7688, preview: false });
    const site = await staticServer();
    try {
      const { page, context, requests } = await openPage(`${site.url}?http=http://127.0.0.1:7474&bolt=bolt://127.0.0.1:7687`, { credentials: AUTH });
      for (const t of ['http', 'bolt']) {
        record('direct', await suite(page, 'discovery', t), 'direct');
        record('direct', await suite(page, 'values', t), 'direct');
        record('direct', await call(page, 'runTransactions', t), 'direct');
      }
      record('direct', await call(page, 'compareTransports'), 'direct');
      // The same page against a server without the ontology preview (D11).
      await page.fill('#url', 'http://127.0.0.1:7475');
      const noPreview = [];
      for (const t of ['http', 'bolt']) {
        if (t === 'bolt') { await page.selectOption('#transport', 'bolt'); await page.fill('#url', 'bolt://127.0.0.1:7688'); }
        const d = await suite(page, 'discovery', t);
        noPreview.push(...d.filter((r) => r.id === 'D11').map((r) => ({ ...r, id: 'D11-no-preview' })));
      }
      record('direct', noPreview, 'direct, preview disabled');
      record('direct', result('T01/T02-network', 'http+bolt', !requests.some((r) => /127\.0\.0\.1:(?!7474|7475|7687|7688|8000|9\/)/.test(r)), { sample: requests.filter((r) => !r.includes('/vendor/')).slice(0, 12) }), 'direct');
      await context.close();
    } finally {
      await site.stop(); await ref.stop(); await plainRef.stop();
    }
  },

  /** Embedded store through the single UI port: every suite, both transports. */
  async embedded() {
    for (const t of ['http', 'bolt']) {
      for (const [name, args, extra] of [
        ['discovery', [], []], ['values', [], []], ['mutations', [], []],
      ]) {
        const nv = await relateviz([freshStore(), ...args]);
        const { page, context } = await openPage(nv.url);
        record('embedded', await suite(page, name, t, ...extra), 'embedded');
        if (name === 'values') record('embedded', await call(page, 'runTransactions', t), 'embedded');
        await context.close(); await nv.stop();
      }
      const empty = await relateviz([':memory:']);
      let { page, context } = await openPage(empty.url);
      record('embedded', (await suite(page, 'discovery', t, { empty: true })).map((r) => ({ ...r, id: `${r.id}-empty` })), 'embedded :memory:');
      await context.close(); await empty.stop();
    }
    const nv = await relateviz([freshStore()]);
    const { page, context } = await openPage(nv.url);
    record('embedded', await call(page, 'compareTransports'), 'embedded');
    await context.close(); await nv.stop();
  },

  /** M11, M12 and the G02 reopen check: restart the binary on one store. */
  async persistence() {
    const store = freshStore();
    for (const t of ['http', 'bolt']) {
      let nv = await relateviz([store]);
      let { page, context } = await openPage(nv.url);
      const eid = await page.evaluate(async (tr) => window.phase0.suites.persistenceWrite(window.phase0.app.adapter(tr)), t);
      const ids = await page.evaluate(async (tr) => window.phase0.suites.identitySnapshot(window.phase0.app.adapter(tr)), t);
      await context.close(); await nv.stop();
      nv = await relateviz([store, '--read-only']);
      ({ page, context } = await openPage(nv.url));
      record('persistence', await page.evaluate(async ([tr, e]) => JSON.parse(window.phase0.stringify(await window.phase0.suites.persistenceCheck(window.phase0.app.adapter(tr), e))), [t, eid]), 'embedded, reopened read-only');
      record('persistence', await page.evaluate(async ([tr, s]) => JSON.parse(window.phase0.stringify(await window.phase0.suites.identityAfterReopen(window.phase0.app.adapter(tr), s))), [t, ids]), 'embedded, reopened read-only');
      record('persistence', await suite(page, 'readOnlyWrite', t), 'embedded --read-only');
      await context.close(); await nv.stop();
    }
  },

  /** O01–O07 with the preview enabled in the embedded process. */
  async ontology() {
    for (const t of ['http', 'bolt']) {
      const store = freshStore();
      let nv = await relateviz([store, '--preview', 'ontology']);
      let { page, context } = await openPage(nv.url);
      record('ontology', await suite(page, 'ontologyMetadata', t), 'embedded --preview ontology');
      await context.close(); await nv.stop();
      nv = await relateviz([store, '--preview', 'ontology']);
      ({ page, context } = await openPage(nv.url));
      record('ontology', await page.evaluate(async (tr) => JSON.parse(window.phase0.stringify(await window.phase0.suites.ontologyAfterReopen(window.phase0.app.adapter(tr)))), t), 'embedded, reopened');
      await context.close(); await nv.stop();
      for (const name of ['ontologyLifecycle', 'graphTypes']) {
        nv = await relateviz([freshStore(), '--preview', 'ontology']);
        ({ page, context } = await openPage(nv.url));
        record('ontology', await suite(page, name, t), 'embedded --preview ontology');
        await context.close(); await nv.stop();
      }
    }
    // Without the preview the embedded store must report the capability as missing.
    const nv = await relateviz([freshStore()]);
    const { page, context } = await openPage(nv.url);
    const d11 = (await suite(page, 'discovery', 'http')).find((r) => r.id === 'D11');
    record('ontology', { ...d11, id: 'D11-embedded-no-preview' }, 'embedded');
    await context.close(); await nv.stop();
  },

  /** N06 and N07: relateviz proxies a remote server through the UI port. */
  async remote() {
    let ref = null;
    try {
      // A fresh reference store per transport: the mutation suite changes it.
      for (const [target, t] of [['http://127.0.0.1:7474/', 'http'], ['bolt://127.0.0.1:7687', 'bolt']]) {
        if (ref) await ref.stop();
        ref = await referenceServer(freshStore());
        const nv = await relateviz([target, '--ui', '8090']);
        const { page, context, requests } = await openPage(nv.url, { credentials: AUTH });
        record('remote', await suite(page, 'discovery', t), `proxy ${target}`);
        record('remote', await call(page, 'runTransactions', t), `proxy ${target}`);
        const write = await suite(page, 'mutations', t);
        record('remote', write.filter((r) => ['M01', 'M02', 'M10'].includes(r.id)), `proxy ${target}`);
        // Port 9 is T04's deliberately unreachable server.
        const foreign = requests.filter((r) => !r.includes('127.0.0.1:8090') && !/127\.0\.0\.1:9\//.test(r));
        record('remote', result(t === 'http' ? 'N06-origin' : 'N07-origin', t, foreign.length === 0, { foreign, sample: requests.filter((r) => !r.includes('/vendor/') && !r.includes('.js')).slice(0, 8) }), `proxy ${target}`);
        const other = t === 'http' ? 'bolt' : 'http';
        const refused = await page.evaluate(async (tr) => window.phase0.app.adapter(tr).run('RETURN 1').then(() => 'accepted', (e) => `${e.kind}: ${e.message}`), other);
        record('remote', result(`${t === 'http' ? 'N06' : 'N07'}-other-transport`, other, refused !== 'accepted', { refused }), `proxy ${target}`);
        await context.close(); await nv.stop();
      }
      // An upstream that is down is reported as a transport failure.
      const nv = await relateviz(['http://127.0.0.1:7499/']);
      const { page, context } = await openPage(nv.url, { credentials: AUTH });
      const down = await page.evaluate(async () => window.phase0.app.adapter('http').run('RETURN 1').then(() => null, (e) => ({ kind: e.kind, message: e.message })));
      record('remote', result('N06-upstream-down', 'http', down && down.kind === 'transport', down), 'proxy to closed port');
      await context.close(); await nv.stop();
    } finally {
      if (ref) await ref.stop();
    }
  },

  /** G05: render the fixture and expand a neighbour without a reload. */
  async graph() {
    const nv = await relateviz([freshStore()]);
    const { page, context } = await openPage(nv.url);
    try {
      await page.fill('#statement', "MATCH (n:Component {key:'a'}) RETURN n");
      await page.click('#run');
      await page.waitForFunction(() => window.phase0.app.state.graph.stats().nodes === 1);
      const first = await page.evaluate(() => window.phase0.app.state.graph.stats());
      await page.dblclick('#graph g.node');
      await page.waitForFunction(() => window.phase0.app.state.graph.stats().nodes > 1);
      const expanded = await page.evaluate(() => window.phase0.app.state.graph.stats());
      await page.fill('#statement', 'MATCH (n) OPTIONAL MATCH (n)-[r]->(m) RETURN n, r, m');
      await page.click('#run');
      await page.waitForFunction(() => window.phase0.app.state.graph.stats().nodes === 6);
      await sleep(1500);
      const box = await page.locator('#graph g.node').first().boundingBox();
      await page.mouse.move(box.x + 12, box.y + 12); await page.mouse.down(); await page.mouse.move(box.x + 120, box.y + 80, { steps: 5 }); await page.mouse.up();
      const all = await page.evaluate(() => window.phase0.app.state.graph.stats());
      fs.mkdirSync(EVIDENCE, { recursive: true });
      await page.locator('#graph').screenshot({ path: path.join(EVIDENCE, 'g05-graph.png') });
      // Alpha's only neighbour is Beta: two parallel edges, one opposite edge and
      // a self-loop. Of three edges between one pair, the middle one stays straight.
      const ok = first.nodes === 1 && expanded.nodes === 2 && expanded.relationships === 4 && expanded.selfLoops === 1
        && all.nodes === 6 && all.relationships === 6 && all.selfLoops === 1 && all.curved === 2;
      record('graph', result('G05', 'http', ok, { first, expanded, all, screenshot: 'evidence/g05-graph.png' }), 'embedded');
    } finally {
      await context.close(); await nv.stop();
    }
  },

  /** N09: session token, origin checks and filesystem scope. */
  async security() {
    const store = freshStore();
    const nv = await relateviz([store, '--ui', '8091']);
    const token = new URL(nv.url).hash.replace('#token=', '');
    const req = (opts, body) => new Promise((resolve) => {
      const r = http.request({ host: '127.0.0.1', port: 8091, ...opts }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: b.slice(0, 200) })); });
      r.on('error', (e) => resolve({ error: e.message }));
      if (body) r.write(body);
      r.end();
    });
    const sql = JSON.stringify({ statement: 'CREATE (:Intruder)' });
    const checks = {
      sessionWithoutToken: await req({ path: '/relateviz/session' }),
      sessionWrongToken: await req({ path: '/relateviz/session', headers: { 'X-RelateViz-Session': 'f'.repeat(64) } }),
      dbWithoutToken: await req({ path: '/db/neo4j/query/v2', method: 'POST', headers: { 'Content-Type': 'application/json' } }, sql),
      crossOriginWithToken: await req({ path: '/db/neo4j/query/v2', method: 'POST', headers: { Origin: 'http://evil.example', 'X-RelateViz-Session': token, 'Content-Type': 'application/json' } }, sql),
      // DNS rebinding: Origin and Host agree, but the page has no token.
      reboundOrigin: await req({ path: '/relateviz/session', headers: { Origin: 'http://evil.example:8091', Host: 'evil.example:8091' } }),
      reboundDbWithGuessedCredentials: await req({ path: '/db/neo4j/query/v2', method: 'POST', headers: { Origin: 'http://evil.example:8091', Host: 'evil.example:8091', Authorization: 'Basic ' + Buffer.from('relateviz:guess').toString('base64'), 'Content-Type': 'application/json' } }, sql),
      sidecarPathTraversal: await req({ path: '/relateviz/config?path=/etc/passwd', headers: { 'X-RelateViz-Session': token } }),
      assetsPublic: await req({ path: '/' }),
    };
    const upgrade = (headers) => new Promise((resolve) => {
      const r = http.request({ host: '127.0.0.1', port: 8091, path: '/', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers } });
      r.on('response', (res) => resolve(res.statusCode)); r.on('upgrade', (res, socket) => { socket.destroy(); resolve(101); }); r.on('error', (e) => resolve(e.message)); r.end();
    });
    // A WebSocket handshake from another origin, and one from a rebound name
    // (Origin and Host agree, so only the Host allowlist can refuse it).
    const bolt = await upgrade({ Origin: 'http://evil.example' });
    const reboundBolt = await upgrade({ Origin: 'http://evil.example:8091', Host: 'evil.example:8091' });
    const loopbackBolt = await upgrade({ Origin: 'http://localhost:8091', Host: 'localhost:8091' });
    const listen = spawnSync('ss', ['-ltnp']).stdout.toString().split('\n').filter((l) => l.includes(`pid=${nv.proc.pid},`)).map((l) => l.trim().split(/\s+/)[3]);
    const intruders = await (async () => {
      const { page, context } = await openPage(nv.url);
      const n = await page.evaluate(async () => (await window.phase0.app.adapter('http').run('MATCH (n:Intruder) RETURN count(n)')).rows[0][0].toString());
      const storage = await page.evaluate(() => ({ stored: !!localStorage.getItem('relateviz.session'), addressBar: window.location.href }));
      await context.close();
      return { n, storage };
    })();
    await nv.stop();
    const logs = nv.output.join('\n');
    const ok = checks.sessionWithoutToken.status === 401 && checks.sessionWrongToken.status === 401 && checks.dbWithoutToken.status === 401 &&
      checks.crossOriginWithToken.status === 403 && checks.reboundOrigin.status === 403 && checks.reboundDbWithGuessedCredentials.status === 403 &&
      checks.assetsPublic.status === 200 && bolt === 403 && reboundBolt === 403 && loopbackBolt === 101 && intruders.n === '0' && listen.every((a) => a.startsWith('127.0.0.1:')) &&
      !intruders.storage.addressBar.includes('token') && logs.split(token).length === 2;
    record('security', result('N09', 'http+bolt', ok, { checks, crossOriginWebSocket: bolt, reboundWebSocket: reboundBolt, loopbackNameWebSocket: loopbackBolt, listening: listen, intruderNodes: intruders.n, browser: intruders.storage, tokenOccurrencesInOutput: logs.split(token).length - 1 }), 'embedded');
  },

  /** L03: tab tracking, reload, interruption, exit and lock release. */
  async lifecycle() {
    const store = freshStore();
    const grace = ['--grace', '3', '--startup-grace', '5'];
    const ev = {};
    // No tab: exits after the startup grace.
    let nv = await relateviz([store, ...grace]);
    const t0 = Date.now();
    let exit = await nv.exited;
    ev.noTab = { exitedAfterMs: exit.at - t0, code: exit.code, message: nv.output.at(-1) };
    // Two tabs, close one, reload the other, close the last.
    nv = await relateviz([store, ...grace]);
    const a = await openPage(nv.url);
    // A second tab of the same browser profile, opened without the fragment.
    const b = await openPage(nv.url.replace(/#.*/, ''), { context: a.context });
    ev.secondTabWithoutFragment = await b.page.evaluate(() => document.getElementById('status').textContent);
    await a.page.close();
    await sleep(5000);
    ev.aliveAfterClosingOneTab = nv.proc.exitCode === null;
    await b.page.reload(); await b.page.waitForSelector('body[data-ready=true]');
    await sleep(4000);
    ev.aliveAfterReload = nv.proc.exitCode === null;
    ev.reloadedTabQuery = await b.page.evaluate(async () => (await window.phase0.app.adapter('http').run('RETURN 1')).rows.length);
    const closed = Date.now();
    await b.context.close();
    exit = await nv.exited;
    ev.lastTabClosed = { exitedAfterMs: exit.at - closed, code: exit.code, message: nv.output.at(-1) };
    ev.reopenAfterExit = await reopenable(store);
    // Interruption shorter than the grace period, through a TCP forward.
    nv = await relateviz([store, ...grace, '--ui', '8092']);
    let forward = tcpForward(18092, 8092);
    const c = await openPage(nv.url.replace(':8092', ':18092'));
    await c.page.waitForFunction(() => document.body.dataset.heartbeat === 'connected');
    await forward.close();
    await c.page.waitForFunction(() => document.body.dataset.heartbeat !== 'connected');
    ev.duringInterruption = await c.page.evaluate(() => document.body.dataset.heartbeat);
    await sleep(1500);
    forward = tcpForward(18092, 8092);
    await c.page.waitForFunction(() => document.body.dataset.heartbeat === 'connected', null, { timeout: 10000 });
    ev.recoveredAfterInterruption = nv.proc.exitCode === null;
    // Ctrl+C with a tab open: the tab shows the disconnected state.
    await stop(nv.proc, 'SIGINT');
    await c.page.waitForFunction(() => document.body.dataset.heartbeat === 'disconnected', null, { timeout: 15000 });
    ev.afterCtrlC = await c.page.evaluate(() => document.getElementById('status').textContent);
    ev.reopenAfterCtrlC = await reopenable(store);
    await c.context.close(); await forward.close();
    // --keep-alive with an extra listener: still running after the last tab.
    nv = await relateviz([store, ...grace, '--keep-alive', '--http', '9093']);
    const d = await openPage(nv.url);
    await d.context.close();
    await sleep(6000);
    ev.keepAliveRunning = nv.proc.exitCode === null;
    ev.keepAliveExtraListener = await httpUp(9093);
    const e = await openPage(nv.url);
    ev.keepAliveNewTab = await e.page.evaluate(() => document.body.dataset.heartbeat);
    await e.context.close(); await nv.stop();
    // An extra listener without --keep-alive does not keep the process.
    nv = await relateviz([store, ...grace, '--http', '9094']);
    const f = await openPage(nv.url);
    const fClosed = Date.now();
    await f.context.close();
    exit = await nv.exited;
    ev.extraListenerWithoutKeepAlive = { exitedAfterMs: exit.at - fClosed };
    const ok = ev.noTab.exitedAfterMs < 9000 && ev.aliveAfterClosingOneTab && ev.aliveAfterReload && ev.reloadedTabQuery === 1 &&
      ev.lastTabClosed.exitedAfterMs < 9000 && ev.reopenAfterExit && ev.recoveredAfterInterruption && ev.afterCtrlC.includes('DISCONNECTED') &&
      ev.reopenAfterCtrlC && ev.keepAliveRunning && ev.keepAliveExtraListener && ev.extraListenerWithoutKeepAlive.exitedAfterMs < 9000;
    record('lifecycle', result('L03', 'http', ok, ev), 'embedded, grace 3s, startup grace 5s');
  },

  /** S01 and S02: sidecar files through the native host, and browser import/export. */
  async sidecar() {
    const ev = {};
    const store = freshStore();
    const adjacent = `${store}.relateviz.json`;
    const styles = fs.readFileSync(path.join(ROOT, 'fixtures', 'styles.json'), 'utf8');
    // Absent: reported, not created.
    let nv = await relateviz([store]);
    let { page, context } = await openPage(nv.url);
    ev.absent = await call(page, 'loadSidecar');
    ev.absentNotCreated = !fs.existsSync(adjacent);
    await context.close(); await nv.stop();
    // Adjacent file: load, change, save; no database write.
    fs.writeFileSync(adjacent, styles);
    for (const args of [[store], [store, '--read-only']]) {
      nv = await relateviz(args);
      ({ page, context } = await openPage(nv.url));
      const before = await page.evaluate(async () => (await window.phase0.app.adapter('http').run('MATCH (n) RETURN count(n)')).rows[0][0].toString());
      const loaded = await call(page, 'loadSidecar');
      const changed = { ...loaded.body, nodes: [{ ...loaded.body.nodes[0], colour: args.length > 1 ? '#000002' : '#000001' }] };
      await page.fill('#config-text', JSON.stringify(changed));
      const saved = await call(page, 'saveSidecar');
      const after = await page.evaluate(async () => (await window.phase0.app.adapter('http').run('MATCH (n) RETURN count(n)')).rows[0][0].toString());
      ev[args.length > 1 ? 'readOnlyStore' : 'writableStore'] = { status: saved.status, fileColour: JSON.parse(fs.readFileSync(adjacent)).nodes[0].colour, nodesBefore: before, nodesAfter: after };
      await context.close(); await nv.stop();
    }
    // Malformed file: load reports it, save keeps it unless replacement is explicit.
    fs.writeFileSync(adjacent, '{ not json');
    nv = await relateviz([store]);
    ({ page, context } = await openPage(nv.url));
    ev.malformedLoad = await call(page, 'loadSidecar');
    await page.fill('#config-text', styles);
    ev.malformedSave = await call(page, 'saveSidecar');
    ev.malformedKept = fs.readFileSync(adjacent, 'utf8') === '{ not json';
    // Unwritable directory. Container-local, because some bind mounts (for
    // example Docker Desktop's) do not enforce permission bits.
    await context.close(); await nv.stop();
    const lockedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relateviz-locked-'));
    const lockedFile = path.join(lockedDir, 'styles.json');
    fs.writeFileSync(lockedFile, styles);
    fs.chmodSync(lockedDir, 0o555);
    nv = await relateviz([store, '--ui-format', lockedFile]);
    ({ page, context } = await openPage(nv.url));
    ev.explicitLoad = (await call(page, 'loadSidecar')).status;
    await page.fill('#config-text', '{"changed": true}');
    ev.unwritableSave = await call(page, 'saveSidecar');
    ev.unwritableKept = fs.readFileSync(lockedFile, 'utf8') === styles;
    fs.chmodSync(lockedDir, 0o755);
    await context.close(); await nv.stop();
    // Read-only file in a writable directory: an atomic rename could replace
    // it, so the host must refuse instead.
    fs.chmodSync(lockedFile, 0o444);
    nv = await relateviz([store, '--ui-format', lockedFile]);
    ({ page, context } = await openPage(nv.url));
    await page.fill('#config-text', '{"changed": true}');
    ev.readOnlyFileSave = await call(page, 'saveSidecar');
    ev.readOnlyFileKept = fs.readFileSync(lockedFile, 'utf8') === styles;
    await context.close(); await nv.stop();
    fs.rmSync(lockedDir, { recursive: true, force: true });
    // Explicit new file: selected destination, created only on save.
    const fresh = path.join(WORK, 'new-styles.json');
    fs.rmSync(fresh, { force: true });
    nv = await relateviz([freshStore('reference-dir'), '--ui-format', fresh]);
    ev.explicitNewNotCreatedAtStart = !fs.existsSync(fresh);
    ({ page, context } = await openPage(nv.url));
    await page.fill('#config-text', styles);
    ev.explicitNewSave = (await call(page, 'saveSidecar')).status;
    ev.explicitNewCreated = fs.existsSync(fresh);
    await context.close(); await nv.stop();
    // Directory store: adjacent file name.
    const dirStore = freshStore('reference-dir');
    nv = await relateviz([dirStore + '/']);
    ({ page, context } = await openPage(nv.url));
    ev.directoryStoreConfigPath = await page.evaluate(() => window.phase0.app.state.session.config.path);
    await context.close(); await nv.stop();
    // Remote proxy with an explicit sidecar.
    const ref = await referenceServer(freshStore());
    const remoteFile = path.join(WORK, 'remote-styles.json');
    fs.writeFileSync(remoteFile, styles);
    nv = await relateviz(['http://127.0.0.1:7474/', '--ui-format', remoteFile]);
    ({ page, context } = await openPage(nv.url, { credentials: AUTH }));
    ev.remoteExplicit = (await call(page, 'loadSidecar')).status;
    await context.close(); await nv.stop(); await ref.stop();
    const s01 = ev.absent.status === 404 && ev.absentNotCreated && ev.writableStore.fileColour === '#000001' && ev.readOnlyStore.fileColour === '#000002' &&
      ev.writableStore.nodesBefore === ev.writableStore.nodesAfter && ev.malformedLoad.status === 422 && ev.malformedSave.status === 409 && ev.malformedKept &&
      ev.unwritableSave.status === 409 && ev.unwritableKept && ev.readOnlyFileSave.status === 409 && ev.readOnlyFileKept && ev.explicitNewNotCreatedAtStart && ev.explicitNewCreated && ev.remoteExplicit === 200 &&
      ev.directoryStoreConfigPath.endsWith('reference-dir.relateviz.json');
    record('sidecar', result('S01', 'native', s01, ev), 'embedded and proxy');

    // S02: static page, file picker import, in-memory change, download export, re-import.
    const site = await staticServer(8001);
    ({ page, context } = await openPage(site.url));
    await page.setInputFiles('#config-import', path.join(ROOT, 'fixtures', 'styles.json'));
    await page.waitForFunction(() => window.phase0.app.state.config !== null);
    const edited = JSON.parse(styles); edited.nodes[0].colour = '#ABCDEF';
    await page.fill('#config-text', JSON.stringify(edited));
    await page.click('#config-apply');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#config-export')]);
    const exported = path.join(WORK, 'exported.json');
    await download.saveAs(exported);
    await page.setInputFiles('#config-import', exported);
    await page.waitForFunction(() => window.phase0.app.state.configSource.includes('exported.json'));
    const reimported = await page.evaluate(() => window.phase0.app.state.config);
    const nativeButtons = await page.evaluate(() => [document.getElementById('config-load').disabled, document.getElementById('config-save').disabled]);
    await context.close(); await site.stop();
    record('sidecar', result('S02', 'static', reimported.nodes[0].colour === '#ABCDEF' && nativeButtons.every(Boolean), { reimported, nativeButtonsDisabled: nativeButtons }), 'static page');
  },

  /** N08: no-argument startup and the independently served frontend. */
  async standalone() {
    const ref = await referenceServer(freshStore());
    const nv = await relateviz([]);
    try {
      const { page, context, requests } = await openPage(nv.url, { credentials: AUTH });
      const status = await page.evaluate(() => document.getElementById('status').textContent);
      await page.fill('#url', 'http://127.0.0.1:7474');
      const http1 = await page.evaluate(async () => (await window.phase0.app.adapter('http').run('MATCH (n) RETURN count(n)')).rows[0][0].toString());
      await page.selectOption('#transport', 'bolt');
      await page.fill('#url', 'bolt://127.0.0.1:7687');
      const bolt1 = await page.evaluate(async () => (await window.phase0.app.adapter('bolt').run('MATCH (n) RETURN count(n)')).rows[0][0].toString());
      const proxyRefused = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: new URL(nv.url).port, path: '/db/neo4j/query/v2', headers: { 'X-RelateViz-Session': new URL(nv.url).hash.slice(7) } }, (r) => { r.resume(); resolve(r.statusCode); }));
      await context.close();
      record('standalone', result('N08-no-argument', 'http+bolt', status.includes('no database selected') && http1 === '6' && bolt1 === '6' && proxyRefused === 404, { status, http: http1, bolt: bolt1, proxyWithoutTarget: proxyRefused, sample: requests.filter((r) => !r.includes('.js')).slice(0, 6) }), 'relateviz without arguments');
      const site = await staticServer(8002);
      const s = await openPage(`${site.url}?http=http://127.0.0.1:7474`, { credentials: AUTH });
      const staticStatus = await s.page.evaluate(() => document.getElementById('status').textContent);
      const staticQuery = await s.page.evaluate(async () => (await window.phase0.app.adapter('http').run('MATCH (n) RETURN count(n)')).rows[0][0].toString());
      await s.context.close(); await site.stop();
      record('standalone', result('N08-static', 'http', staticStatus.startsWith('Static page') && staticQuery === '6', { status: staticStatus, nodes: staticQuery }), 'generic static server');
    } finally {
      await nv.stop(); await ref.stop();
    }
  },

  /** N02: local stores, access modes, creation, locking and reopen. */
  async cli() {
    const ev = {};
    const count = async (nv) => (await proxiedQuery(nv, 'MATCH (n) RETURN count(n) AS n')).data.values[0][0];
    const writes = async (nv) => {
      const r = await proxiedQuery(nv, "CREATE (n:N02Probe) WITH n DELETE n RETURN 'written' AS w");
      return r.errors ? `refused: ${r.errors[0].code} ${r.errors[0].message}` : 'written';
    };
    for (const [name, args] of [['file', [freshStore()]], ['directory', [freshStore('reference-dir')]], ['memory', [':memory:']], ['readOnly', [freshStore(), '--read-only']]]) {
      const nv = await relateviz(args);
      const session = await nativeJson(nv, '/relateviz/session');
      ev[name] = { store: session.store, readOnly: session.readOnly, nodes: await count(nv), write: await writes(nv) };
      await nv.stop();
    }
    // Explicit creation, then reopen with the reference CLI.
    const created = path.join(WORK, 'n02-new.rl');
    fs.rmSync(created, { recursive: true, force: true });
    let nv = await relateviz([created, '--create']);
    ev.create = { nodes: await count(nv), write: await writes(nv) };
    await nv.stop();
    ev.create.existsAfterExit = fs.existsSync(created);
    ev.create.reopenedByReferenceCli = await reopenable(created);
    // Refused invocations: each must exit non-zero with a useful message.
    const missing = path.join(WORK, 'n02-missing.rl');
    fs.rmSync(missing, { recursive: true, force: true });
    ev.missingWithoutCreate = refused([missing]);
    ev.missingNotCreated = !fs.existsSync(missing);
    ev.createExisting = refused([created, '--create']);
    ev.readOnlyCreate = refused([created, '--read-only', '--create']);
    ev.unsupportedScheme = refused(['ftp://example.com/x']);
    // A store already held open by a writer: the reference server, then
    // another relateviz.
    const held = freshStore();
    const ref = await referenceServer(held, { http: 7476, bolt: 7689 });
    ev.heldByReferenceServer = refused([held]);
    ev.heldByReferenceServerReadOnly = refused([held, '--read-only']);
    await ref.stop();
    nv = await relateviz([held]);
    ev.heldByRelateviz = refused([held, '--ui', '0']);
    ev.referenceCliWhileHeld = spawnSync(RELATE, ['query', '--database', held, 'RETURN 1'], { encoding: 'utf8', timeout: 20000 }).status;
    // Shutdown and immediate reopen.
    await nv.stop();
    const t0 = Date.now();
    nv = await relateviz([held]);
    ev.immediateReopen = { reopenedAfterMs: Date.now() - t0, nodes: await count(nv) };
    await nv.stop();
    const refusedOk = (r) => r.code !== 0 && r.code !== null && r.message.length > 0;
    const ok = ev.file.nodes === 6 && ev.file.write === 'written' && ev.file.readOnly === false &&
      ev.directory.nodes === 6 && ev.directory.write === 'written' && ev.memory.nodes === 0 && ev.memory.write === 'written' &&
      ev.readOnly.readOnly === true && ev.readOnly.write.startsWith('refused') && ev.readOnly.nodes === 6 &&
      ev.create.nodes === 0 && ev.create.existsAfterExit && ev.create.reopenedByReferenceCli &&
      refusedOk(ev.missingWithoutCreate) && ev.missingNotCreated && refusedOk(ev.createExisting) && refusedOk(ev.readOnlyCreate) && refusedOk(ev.unsupportedScheme) &&
      refusedOk(ev.heldByReferenceServer) && refusedOk(ev.heldByRelateviz) && ev.referenceCliWhileHeld !== 0 && ev.immediateReopen.nodes === 6;
    record('cli', result('N02', 'http', ok, ev), 'embedded');
  },

  /** N05: optional standard HTTP and Bolt listeners beside the UI. */
  async listeners() {
    const ev = {};
    const store = freshStore();
    const nv = await relateviz([store, '--ui', '8093', '--http', '9090', '--bolt', '1010', '--keep-alive']);
    try {
      ev.printed = nv.output.filter((l) => /listener|credentials|RelateViz UI/.test(l)).map((l) => l.replace(/#token=\w+/, '#token=…').replace(/\/ \w+$/, '/ …'));
      const creds = /credentials for the additional listeners: (\S+) \/ (\S+)/.exec(nv.output.join('\n'));
      const auth = { user: creds[1], password: creds[2] };
      // HTTP client on the extra listener writes; the Bolt client and the UI read.
      const basic = 'Basic ' + Buffer.from(`${auth.user}:${auth.password}`).toString('base64');
      const post = (statement) => fetch('http://127.0.0.1:9090/db/neo4j/query/v2', { method: 'POST', headers: { Authorization: basic, 'Content-Type': 'application/json' }, body: JSON.stringify({ statement }) }).then((r) => r.json());
      ev.httpWrite = (await post("CREATE (n:N05Probe {via:'http'}) RETURN count(n) AS n")).data.values[0][0];
      const neo4j = require(path.join(ROOT, 'web', 'node_modules', 'neo4j-driver'));
      const driver = neo4j.driver('bolt://127.0.0.1:1010', neo4j.auth.basic(auth.user, auth.password));
      const session = driver.session();
      ev.boltRead = (await session.run('MATCH (n:N05Probe) RETURN n.via AS via')).records.map((r) => r.get('via'));
      await session.close(); await driver.close();
      ev.uiRead = (await proxiedQuery(nv, 'MATCH (n:N05Probe) RETURN count(n) AS n')).data.values[0][0];
      await post('MATCH (n:N05Probe) DELETE n');
      ev.portConflict = refused([freshStore(), '--ui', '0', '--http', '9090']);
      ev.uiPortConflict = refused([freshStore(), '--ui', '8093']);
    } finally {
      await nv.stop();
    }
    // Read-only access applies to the extra listeners too.
    const ro = await relateviz([store, '--read-only', '--http', '9090']);
    try {
      const creds = /credentials for the additional listeners: (\S+) \/ (\S+)/.exec(ro.output.join('\n'));
      const r = await fetch('http://127.0.0.1:9090/db/neo4j/query/v2', { method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(`${creds[1]}:${creds[2]}`).toString('base64'), 'Content-Type': 'application/json' }, body: JSON.stringify({ statement: 'CREATE (n:N05Probe) RETURN n' }) }).then((x) => x.json());
      ev.readOnlyExtraListener = r.errors ? `refused: ${r.errors[0].code}` : 'written';
    } finally {
      await ro.stop();
    }
    const ok = ev.httpWrite === 1 && ev.boltRead.join() === 'http' && ev.uiRead === 1 && ev.printed.some((l) => l.includes('127.0.0.1:9090')) &&
      ev.printed.some((l) => l.includes('bolt://127.0.0.1:1010')) && ev.portConflict.code !== 0 && ev.portConflict.message.includes('9090') &&
      ev.uiPortConflict.code !== 0 && ev.readOnlyExtraListener.startsWith('refused');
    record('listeners', result('N05', 'http+bolt', ok, ev), 'embedded, extra listeners');
  },

  /** L01: browser launch through $BROWSER, failure and suppression. */
  async launch() {
    const ev = {};
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relateviz-browser-'));
    const log = path.join(dir, 'args.log');
    const recorder = path.join(dir, 'record-browser');
    fs.writeFileSync(recorder, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> '${log}'; done\n`, { mode: 0o755 });
    const failing = path.join(dir, 'failing-browser');
    fs.writeFileSync(failing, '#!/bin/sh\necho "no display" >&2\nexit 3\n', { mode: 0o755 });
    const slow = path.join(dir, 'slow-browser');
    fs.writeFileSync(slow, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${log}'\nsleep 10\n`, { mode: 0o755 });
    /** Run relateviz until it reports the launch outcome, then stop it. */
    const run = async (args, env) => {
      fs.rmSync(log, { force: true });
      const proc = spawn(RELATEVIZ, args, { cwd: WORK, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      children.add(proc);
      const lines = [];
      proc.stdout.on('data', (c) => lines.push(...c.toString().split('\n').filter(Boolean)));
      proc.stderr.on('data', (c) => lines.push(...c.toString().split('\n').filter(Boolean)));
      await waitFor(() => lines.some((l) => /^(Opened the browser|Could not open a browser|Browser launch disabled)/.test(l)), 15000);
      const url = (lines.find((l) => l.startsWith('RelateViz UI: ')) || '').slice('RelateViz UI: '.length);
      const printedFirst = lines.findIndex((l) => l.startsWith('RelateViz UI: ')) < lines.findIndex((l) => /^(Opened|Could not|Browser launch)/.test(l));
      const received = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
      // The printed URL still works after the launch outcome.
      const status = url ? (await fetch(new URL('/relateviz/session', url), { headers: { 'X-RelateViz-Session': new URL(url).hash.slice(7) } })).status : null;
      await stop(proc);
      return { outcome: lines.find((l) => /^(Opened|Could not|Browser launch)/.test(l)), printedFirst, url: url.replace(/#token=\w+/, '#token=…'), received: received.map((r) => r.replace(/#token=\w+/, '#token=…')), urlIntact: received.length > 0 && received.every((r) => r === url), urlStillServes: status };
    };
    const store = freshStore();
    ev.recorder = await run([store, '--ui', '8094'], { BROWSER: recorder });
    ev.withoutDatabase = await run(['--ui', '8094'], { BROWSER: recorder });
    ev.list = await run([store, '--ui', '8094'], { BROWSER: `/nonexistent/browser${path.delimiter}${recorder}` });
    ev.percentS = await run([store, '--ui', '8094'], { BROWSER: `${recorder} --new-window %s` });
    ev.failing = await run([store, '--ui', '8094'], { BROWSER: failing });
    ev.stillRunning = await run([store, '--ui', '8094'], { BROWSER: slow });
    ev.noBrowser = await run([store, '--ui', '8094', '--no-browser'], { BROWSER: recorder });
    const fallbackEnv = { BROWSER: '', PATH: dir };
    ev.unsetWithoutFallback = await run([store, '--ui', '8094'], fallbackEnv);
    fs.copyFileSync(recorder, path.join(dir, 'xdg-open'));
    ev.unsetXdgOpenFallback = await run([store, '--ui', '8094'], fallbackEnv);
    fs.rmSync(dir, { recursive: true, force: true });
    const ok = ev.recorder.urlIntact && ev.recorder.printedFirst && ev.withoutDatabase.urlIntact && ev.list.urlIntact &&
      ev.percentS.received.join(' ') === `--new-window ${ev.percentS.url}` &&
      ev.failing.outcome.startsWith('Could not open') && ev.failing.urlStillServes === 200 &&
      ev.stillRunning.outcome.startsWith('Opened') && ev.noBrowser.outcome.startsWith('Browser launch disabled') && ev.noBrowser.received.length === 0 &&
      ev.unsetWithoutFallback.outcome.startsWith('Could not open') && ev.unsetWithoutFallback.urlStillServes === 200 && ev.unsetXdgOpenFallback.urlIntact;
    record('launch', result('L01', 'native', ok, ev), 'development container (Linux)');
  },
};

/** GET a native endpoint with the session token. */
async function nativeJson(nv, pathname) {
  const url = new URL(nv.url);
  const r = await fetch(new URL(pathname, url), { headers: { 'X-RelateViz-Session': url.hash.slice(7) } });
  return r.json();
}

/** Run a statement through relateviz's proxied HTTP endpoint, as a non-browser client. */
async function proxiedQuery(nv, statement) {
  const url = new URL(nv.url);
  const token = url.hash.slice(7);
  const { credentials } = await nativeJson(nv, '/relateviz/session');
  const r = await fetch(new URL('/db/neo4j/query/v2', url), {
    method: 'POST',
    headers: { 'X-RelateViz-Session': token, 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(`${credentials.user}:${credentials.password}`).toString('base64') },
    body: JSON.stringify({ statement }),
  });
  return r.json();
}

/** Run relateviz expecting it to refuse to start. */
function refused(args) {
  const r = spawnSync(RELATEVIZ, [...args, '--no-browser', '--startup-grace', '1'], { cwd: WORK, encoding: 'utf8', timeout: 30000 });
  return { code: r.status, message: (r.stderr || '').trim().split('\n').filter(Boolean).slice(0, 2).join(' | ') };
}

function tcpForward(listenPort, targetPort) {
  const sockets = new Set();
  const server = net.createServer((c) => {
    const u = net.connect(targetPort, '127.0.0.1');
    sockets.add(c); sockets.add(u);
    c.pipe(u).pipe(c);
    const end = () => { c.destroy(); u.destroy(); };
    c.on('error', end); u.on('error', end); c.on('close', end); u.on('close', end);
  }).listen(listenPort, '127.0.0.1');
  return { close: () => new Promise((resolve) => { for (const s of sockets) s.destroy(); server.close(resolve); }) };
}

/** Whether the reference CLI can open the store (that is, the lock is released). */
async function reopenable(store) {
  const r = spawnSync(RELATE, ['query', '--database', store, '--mode', 'jsonl', 'MATCH (n) RETURN count(n) AS n'], { encoding: 'utf8', timeout: 20000 });
  return r.status === 0;
}

(async () => {
  const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(scenarios);
  fs.mkdirSync(WORK, { recursive: true });
  fs.mkdirSync(EVIDENCE, { recursive: true });
  browser = await chromium.launch();
  let failed = 0;
  for (const name of names) {
    console.log(`== ${name}`);
    const start = results.length;
    try {
      await scenarios[name]();
    } catch (error) {
      record(name, result(`${name}-harness`, '', false, { error: String(error.stack || error) }), 'harness');
    }
    const mine = results.slice(start);
    failed += mine.filter((r) => r.status === 'FAIL').length;
    fs.writeFileSync(path.join(EVIDENCE, `${name}.json`), JSON.stringify(mine, null, 1) + '\n');
  }
  await browser.close();
  for (const c of children) await stop(c);
  const limits = results.filter((r) => r.status === 'LIMIT').length;
  console.log(`${results.length - failed - limits} passed, ${limits} documented limits, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
