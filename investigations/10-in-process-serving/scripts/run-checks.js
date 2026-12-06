// Issue #10 checks: drives the experiment binary in `tcp` and `inproc` modes
// with headless Chromium (the browser Bolt driver over WebSocket, fetch for
// HTTP) and with Node clients for the optional listeners. Writes
// evidence/results.json and prints a summary.
//
// NODE_PATH=<playwright>/node_modules BIN=<path to inproc-serving> \
//   timeout 900 node scripts/run-checks.js
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { chromium } = require('playwright');
const neo4j = require('neo4j-driver');

const ROOT = path.join(__dirname, '..');
const BIN = process.env.BIN;
const USER = 'neo4j';
const PASS = 'issue-10-test-only';
const TOKEN = 'test-token';
const results = {};
let browser;

function start(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(BIN, ['--token', TOKEN, ...args], { cwd: ROOT });
    const info = { proc, stderr: '', extra: {} };
    let out = '';
    proc.stderr.on('data', d => { info.stderr += d; });
    proc.stdout.on('data', d => {
      out += d;
      for (const line of out.split('\n')) {
        const m = line.match(/^EXTRA_(HTTP|BOLT) (\S+)/);
        if (m) info.extra[m[1].toLowerCase()] = m[2];
        const r = line.match(/^READY (\S+)/);
        if (r && !info.url) { info.url = r[1]; resolve(info); }
      }
    });
    proc.on('exit', code => { if (!info.url) reject(new Error(`exited ${code}: ${info.stderr}`)); });
  });
}

const stop = info => new Promise(r => { info.proc.on('exit', r); info.proc.kill('SIGTERM'); });

async function page(url) {
  const p = await browser.newPage();
  await p.goto(url);
  return p;
}

// Code run inside the page. `cfg` carries credentials and the token.
const pageLib = `
window.http = async (cfg, statement, extra = {}, route = 'query/v2', method = 'POST') => {
  const headers = { 'content-type': 'application/json', 'x-relateviz-session': cfg.token };
  if (cfg.user) headers.authorization = 'Basic ' + btoa(cfg.user + ':' + cfg.pass);
  const t0 = performance.now();
  const r = await fetch('/db/neo4j/' + route, { method, headers, body: method === 'DELETE' ? undefined : JSON.stringify({ statement, ...extra }) });
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body, ms: performance.now() - t0 };
};
window.bolt = (cfg) => neo4j.driver('bolt://' + location.host,
  cfg.user ? neo4j.auth.basic(cfg.user, cfg.pass) : neo4j.auth.basic('nobody', 'wrong'),
  { encrypted: false, maxConnectionPoolSize: 50, connectionAcquisitionTimeout: 10000 });
window.stats = xs => { const s = [...xs].sort((a, b) => a - b); return {
  n: s.length, median: +s[Math.floor(s.length / 2)].toFixed(3), p95: +s[Math.floor(s.length * 0.95)].toFixed(3) }; };
`;

async function inPage(p, fn, arg) {
  await p.evaluate(pageLib);
  return p.evaluate(fn, arg);
}

// Raw HTTP/1.1 request over TCP, so any header (Origin, Upgrade) can be set.
function raw(url, request) {
  const u = new URL(url);
  return new Promise((resolve) => {
    const s = net.connect(+u.port, u.hostname, () => s.write(request));
    let data = '';
    s.on('data', d => { data += d.toString('latin1'); if (data.includes('\r\n\r\n')) s.destroy(); });
    s.on('close', () => resolve(data.split('\r\n')[0]));
    s.on('error', e => resolve('error ' + e.message));
    setTimeout(() => s.destroy(), 3000);
  });
}

const wsRequest = (host, origin) => `GET / HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
  `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${origin ? `Origin: ${origin}\r\n` : ''}\r\n`;

// 1. Function, cost and front-server checks, in both modes, with upstream
// authentication on (as ADR-0007 does today).
async function basics(mode, extraArgs = []) {
  const s = await start(['--mode', mode, '--auth', `${USER}:${PASS}`, ...extraArgs]);
  const host = new URL(s.url).host;
  const p = await page(s.url);
  const cfg = { token: TOKEN, user: USER, pass: PASS };
  const r = await inPage(p, async (cfg) => {
    const out = {};
    out.httpReturn1 = (await http(cfg, 'RETURN 1 AS x')).body.data;
    out.httpWrongPassword = (await http({ ...cfg, pass: 'wrong' }, 'RETURN 1')).status;
    const begin = await http(cfg, "CREATE (:T {via: 'http-tx'})", {}, 'query/v2/tx');
    const id = begin.body.transaction && begin.body.transaction.id;
    const run = await http(cfg, "CREATE (:T {via: 'http-tx'})", {}, `query/v2/tx/${id}`);
    const commit = await http(cfg, 'RETURN 1', {}, `query/v2/tx/${id}/commit`);
    out.httpExplicitTx = { begin: begin.status, run: run.status, commit: commit.status };
    const big = await http(cfg, 'UNWIND range(1, 200000) AS x RETURN x');
    out.httpStream200k = { status: big.status, rows: big.body.data.values.length, ms: Math.round(big.ms) };

    const d = bolt(cfg);
    const sess = d.session();
    out.boltReturn1 = (await sess.run('RETURN 1 AS x')).records[0].get('x').toNumber();
    const tx = sess.beginTransaction();
    await tx.run("CREATE (:T {via: 'bolt-tx'})");
    await tx.commit();
    out.boltReadsHttpWrites = (await sess.run("MATCH (n:T {via: 'http-tx'}) RETURN count(n) AS c")).records[0].get('c').toNumber();
    out.httpReadsBoltWrites = (await http(cfg, "MATCH (n:T {via: 'bolt-tx'}) RETURN count(n) AS c")).body.data.values[0][0];
    const bigBolt = performance.now();
    out.boltStream200kRows = (await sess.run('UNWIND range(1, 200000) AS x RETURN x')).records.length;
    out.boltStream200kMs = Math.round(performance.now() - bigBolt);
    const wrong = bolt({ ...cfg, pass: 'wrong' });
    try { await wrong.executeQuery('RETURN 1'); out.boltWrongPassword = 'accepted'; }
    catch (e) { out.boltWrongPassword = e.code; }
    await wrong.close();

    // Latency: sequential small queries after warm-up.
    for (let i = 0; i < 20; i++) { await http(cfg, 'RETURN 1'); await sess.run('RETURN 1'); }
    const h = [], b = [];
    for (let i = 0; i < 300; i++) { const t = performance.now(); await http(cfg, 'RETURN 1'); h.push(performance.now() - t); }
    for (let i = 0; i < 300; i++) { const t = performance.now(); await sess.run('RETURN 1'); b.push(performance.now() - t); }
    out.latencyHttpMs = stats(h);
    out.latencyBoltMs = stats(b);

    // Concurrency: 50 parallel HTTP requests, 20 parallel Bolt sessions.
    const ph = await Promise.all(Array.from({ length: 50 }, () => http(cfg, 'UNWIND range(1, 20000) AS x RETURN count(x)')));
    out.parallelHttp50 = ph.map(x => x.status).reduce((a, s) => (a[s] = (a[s] || 0) + 1, a), {});
    const pb = await Promise.allSettled(Array.from({ length: 20 }, async () => {
      const s2 = d.session(); try { return (await s2.run('UNWIND range(1, 20000) AS x RETURN count(x) AS c')).records[0].get('c').toNumber(); } finally { await s2.close(); }
    }));
    out.parallelBolt20 = pb.map(x => x.status).reduce((a, s) => (a[s] = (a[s] || 0) + 1, a), {});
    await sess.close();
    await d.close();
    return out;
  }, cfg);
  r.noToken = await raw(s.url, `POST /db/neo4j/query/v2 HTTP/1.1\r\nHost: ${host}\r\nContent-Length: 2\r\n\r\n{}`);
  r.foreignOriginHttp = await raw(s.url, `POST /db/neo4j/query/v2 HTTP/1.1\r\nHost: ${host}\r\nOrigin: http://evil.example\r\nx-relateviz-session: ${TOKEN}\r\nContent-Length: 2\r\n\r\n{}`);
  r.foreignOriginWebSocket = await raw(s.url, wsRequest(host, 'http://evil.example'));
  r.rebindHostWebSocket = await raw(s.url, wsRequest('attacker.example:' + new URL(s.url).port, null));
  r.noOriginWebSocket = await raw(s.url, wsRequest(host, null));
  await p.close();
  await stop(s);
  return r;
}

// 2. With upstream authentication off, can any local process run Bolt on the
// public port? (HTTP stays behind the session token.)
async function noAuth() {
  const s = await start(['--mode', 'inproc']);
  const p = await page(s.url);
  const r = await inPage(p, async () => {
    const d = bolt({});   // deliberately wrong credentials
    const out = {};
    try { out.boltWithArbitraryCredentials = (await d.executeQuery('RETURN 1 AS x')).records[0].get('x').toNumber(); }
    catch (e) { out.boltWithArbitraryCredentials = e.code; }
    await d.close();
    out.httpWithoutBasicButWithToken = (await http({ token: 'test-token' }, 'RETURN 1')).status;
    return out;
  });
  r.noOriginWebSocketUpgrade = await raw(s.url, wsRequest(new URL(s.url).host, null));
  await p.close();
  await stop(s);
  return r;
}

// 3. Per-listener controls on the in-process path.
async function controls() {
  const out = {};
  const cfg = { token: TOKEN, user: USER, pass: PASS };
  const slow = 'UNWIND range(1, 2000000000) AS x RETURN count(x)';

  let s = await start(['--mode', 'inproc', '--auth', `${USER}:${PASS}`, '--statement-timeout-ms', '300']);
  let p = await page(s.url);
  out.statementTimeout300ms = await inPage(p, async ({ cfg, slow }) => {
    const h = await http(cfg, slow);
    const d = bolt(cfg);
    let boltCode;
    const t = performance.now();
    try { await d.executeQuery(slow); boltCode = 'completed'; } catch (e) { boltCode = e.code; }
    const boltMs = Math.round(performance.now() - t);
    await d.close();
    return { http: { status: h.status, ms: Math.round(h.ms), code: h.body.errors && h.body.errors[0].code }, bolt: { code: boltCode, ms: boltMs } };
  }, { cfg, slow });
  await p.close(); await stop(s);

  // HttpConfig connection cap of 1: the private listener applies it, the
  // in-process path does not (no accept loop).
  for (const mode of ['tcp', 'inproc']) {
    s = await start(['--mode', mode, '--auth', `${USER}:${PASS}`, '--http-cap', '1']);
    p = await page(s.url);
    out[`httpCap1_${mode}`] = await inPage(p, async (cfg) => {
      const rs = await Promise.all(Array.from({ length: 20 }, () => http(cfg, 'UNWIND range(1, 300000) AS x RETURN count(x)')));
      return rs.map(x => x.status).reduce((a, st) => (a[st] = (a[st] || 0) + 1, a), {});
    }, cfg);
    await p.close(); await stop(s);
  }

  // WebSocket session cap of 1 (WsConfig, applied inside serve_websocket).
  s = await start(['--mode', 'inproc', '--auth', `${USER}:${PASS}`, '--ws-cap', '1']);
  p = await page(s.url);
  out.wsCap1_inproc = await inPage(p, async (cfg) => {
    const a = bolt(cfg), b = bolt(cfg);
    const sa = a.session();
    await sa.run('RETURN 1');            // holds the one permitted session
    let second;
    try { await b.executeQuery('RETURN 1'); second = 'accepted'; } catch (e) { second = e.code || String(e.message).slice(0, 80); }
    await sa.close(); await a.close(); await b.close();
    return { secondSession: second };
  }, cfg);
  await p.close(); await stop(s);

  // Bolt idle timeout of 2 s, armed by upstream through SocketTimeouts.
  s = await start(['--mode', 'inproc', '--auth', `${USER}:${PASS}`, '--bolt-idle-secs', '2']);
  p = await page(s.url);
  const t0 = Date.now();
  out.boltIdle2s = await inPage(p, async (cfg) => {
    const d = bolt(cfg);
    const sess = d.session();
    await sess.run('RETURN 1');
    await new Promise(r => setTimeout(r, 4000));
    let after;
    try { after = (await sess.run('RETURN 2 AS x')).records[0].get('x').toNumber(); } catch (e) { after = e.code; }
    await sess.close(); await d.close();
    return { queryAfterIdle: after };
  }, cfg);
  await new Promise(r => setTimeout(r, 500));
  out.boltIdle2s.serverLog = s.stderr.split('\n').filter(l => l.includes('session ended') || l.includes('idle')).slice(0, 4);
  out.boltIdle2s.elapsedMs = Date.now() - t0;
  await p.close(); await stop(s);
  return out;
}

// 4. The optional --http and --bolt listeners share the database instance
// with the in-process path.
async function sharedInstance() {
  const s = await start(['--mode', 'inproc', '--auth', `${USER}:${PASS}`, '--http', '0', '--bolt', '0']);
  const p = await page(s.url);
  const cfg = { token: TOKEN, user: USER, pass: PASS };
  const out = { extra: s.extra };
  await inPage(p, async (cfg) => {
    const d = bolt(cfg);
    await d.executeQuery("CREATE (:S {via: 'inproc-bolt'})");
    await d.close();
  }, cfg);
  const auth = 'Basic ' + Buffer.from(`${USER}:${PASS}`).toString('base64');
  const viaExtraHttp = await fetch(s.extra.http + '/db/neo4j/query/v2', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: auth },
    body: JSON.stringify({ statement: "MATCH (n:S {via: 'inproc-bolt'}) RETURN count(n)" }) });
  out.extraHttpReadsInprocWrite = (await viaExtraHttp.json()).data.values[0][0];
  const d = neo4j.driver(s.extra.bolt, neo4j.auth.basic(USER, PASS));
  out.extraBoltReadsInprocWrite = (await d.executeQuery("MATCH (n:S {via: 'inproc-bolt'}) RETURN count(n) AS c")).records[0].get('c').toNumber();
  await d.executeQuery("CREATE (:S {via: 'extra-bolt'})");
  await d.close();
  out.inprocHttpReadsExtraBoltWrite = await inPage(p, async (cfg) =>
    (await http(cfg, "MATCH (n:S {via: 'extra-bolt'}) RETURN count(n)")).body.data.values[0][0], cfg);
  await p.close();
  await stop(s);
  return out;
}

(async () => {
  if (!BIN) throw new Error('set BIN to the inproc-serving binary');
  browser = await chromium.launch();
  try {
    results.basics_tcp = await basics('tcp');
    results.basics_inproc = await basics('inproc');
    // The prototype's front server leaves Nagle's algorithm on; for comparison.
    results.basics_tcp_nagle = await basics('tcp', ['--nagle']);
    results.basics_inproc_nagle = await basics('inproc', ['--nagle']);
    results.noAuth_inproc = await noAuth();
    results.controls = await controls();
    results.sharedInstance = await sharedInstance();
  } finally {
    await browser.close();
  }
  fs.mkdirSync(path.join(ROOT, 'evidence'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'evidence', 'results.json'), JSON.stringify(results, null, 2) + '\n');
  console.log(JSON.stringify(results, null, 2));
})().catch(e => { console.error(e); process.exit(1); });
