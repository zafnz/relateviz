// Issue #11 checks. Starts the session-auth harness in each auth mode and
// records how HTTP and Bolt clients authenticate, what the engine reports as
// the user, which files appear beside the store, and the optional listeners'
// origin policy and caps. Writes evidence/results.json.
//
//   BIN=$CARGO_TARGET_DIR/release/session-auth RELATE=/path/to/relate \
//     NODE_PATH=/path/to/playwright/node_modules timeout 600 node scripts/run-checks.js

'use strict';
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const neo4j = require('neo4j-driver');

const BIN = process.env.BIN;
const RELATE = process.env.RELATE;
const TOKEN = 'a3f9c2d8e1b74f6a9c0d2e4f6a8b1c3d';
const WRONG = 'b3f9c2d8e1b74f6a9c0d2e4f6a8b1c3d';
const results = {};
const children = [];

function record(key, value) {
  results[key] = value;
  console.log(key, JSON.stringify(value));
}

function start(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
      const m = out.match(/READY (\{.*\})/);
      if (m) resolve({ child, ports: JSON.parse(m[1]), banner: out.split('\n').filter((l) => l.startsWith('BANNER')) });
    });
    child.stderr.on('data', (d) => process.stderr.write(`[harness] ${d}`));
    child.on('exit', (code) => reject(new Error(`harness exited ${code}: ${out}`)));
  });
}

function stop(h) {
  h.child.removeAllListeners('exit');
  h.child.kill('SIGKILL');
}

// ---- HTTP ---------------------------------------------------------------

function basic(user, pass) {
  return 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
}

function httpRequest(port, { method = 'POST', path: p = '/db/neo4j/query/v2', headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      { host: '127.0.0.1', port, method, path: p, headers: { ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...headers } },
      (res) => {
        let text = '';
        res.on('data', (d) => (text += d));
        res.on('end', () => {
          let json;
          try { json = JSON.parse(text); } catch { json = undefined; }
          resolve({ status: res.statusCode, json, challenge: res.headers['www-authenticate'], ms: Date.now() - started });
        });
      },
    );
    req.on('error', (e) => resolve({ error: e.code || e.message, ms: Date.now() - started }));
    if (data) req.write(data);
    req.end();
  });
}

const query = (statement) => ({ statement });

async function httpAuthChecks(port, mode) {
  const q = query('RETURN 1 AS n');
  const r = {};
  const cases = {
    basicRelateviz: basic('relateviz', TOKEN),
    basicAnyUser: basic('anyone', TOKEN),
    basicEmptyUser: basic('', TOKEN),
    bearer: `Bearer ${TOKEN}`,
    basicWrong: basic('relateviz', WRONG),
    bearerWrong: `Bearer ${WRONG}`,
  };
  for (const [name, authorization] of Object.entries(cases)) {
    const res = await httpRequest(port, { headers: { authorization }, body: q });
    r[name] = { status: res.status, challenge: res.challenge, ms: res.status === 401 ? res.ms : undefined };
  }
  const none = await httpRequest(port, { body: q });
  r.noCredential = { status: none.status, challenge: none.challenge };
  const user = await httpRequest(port, { headers: { authorization: mode === 'basic' ? cases.basicRelateviz : cases.bearer }, body: query('CALL dbms.showCurrentUser()') });
  r.showCurrentUser = user.json?.data?.values ?? user.status;
  return r;
}

// Explicit transaction: begin with one credential form, run and commit with
// the other. Under Custom both forms map to one owner.
async function httpTxChecks(port, mode) {
  const a = mode === 'custom' ? `Bearer ${TOKEN}` : basic('relateviz', TOKEN);
  const b = mode === 'custom' ? basic('someone', TOKEN) : basic('relateviz', TOKEN);
  const begin = await httpRequest(port, { path: '/db/neo4j/query/v2/tx', headers: { authorization: a }, body: query('CREATE (:T {k: 1})') });
  const id = begin.json?.transaction?.id;
  const run = await httpRequest(port, { path: `/db/neo4j/query/v2/tx/${id}`, headers: { authorization: b }, body: query('MATCH (t:T) RETURN count(t) AS c') });
  const commit = await httpRequest(port, { path: `/db/neo4j/query/v2/tx/${id}/commit`, headers: { authorization: b }, body: query('RETURN 1') });
  return { begin: begin.status, txId: id !== undefined, run: run.status, commit: commit.status };
}

// ---- Raw Bolt ------------------------------------------------------------

function packString(s) {
  const b = Buffer.from(s, 'utf8');
  if (b.length < 16) return Buffer.concat([Buffer.from([0x80 | b.length]), b]);
  if (b.length < 256) return Buffer.concat([Buffer.from([0xd0, b.length]), b]);
  const h = Buffer.alloc(3); h[0] = 0xd1; h.writeUInt16BE(b.length, 1);
  return Buffer.concat([h, b]);
}
function packMap(obj) {
  const parts = [Buffer.from([0xa0 | Object.keys(obj).length])];
  for (const [k, v] of Object.entries(obj)) {
    parts.push(packString(k));
    parts.push(typeof v === 'string' ? packString(v) : packMap(v));
  }
  return Buffer.concat(parts);
}
function message(sig, fields) {
  const body = Buffer.concat([Buffer.from([0xb0 | fields.length, sig]), ...fields]);
  const head = Buffer.alloc(2); head.writeUInt16BE(body.length);
  return Buffer.concat([head, body, Buffer.from([0, 0])]);
}
// The string at `off` (a RECORD's first field sits at offset 3).
function unpackString(b, off) {
  const m = b[off];
  if ((m & 0xf0) === 0x80) return b.subarray(off + 1, off + 1 + (m & 0x0f)).toString('utf8');
  if (m === 0xd0) return b.subarray(off + 2, off + 2 + b[off + 1]).toString('utf8');
  return `marker 0x${m.toString(16)}`;
}
const HELLO = 0x01, LOGON = 0x6a, RUN = 0x10, PULL = 0x3f;
const SIG = { 0x70: 'SUCCESS', 0x7f: 'FAILURE', 0x71: 'RECORD', 0x7e: 'IGNORED' };

// A byte pipe to the server: plain TCP, or a WebSocket (binary frames).
function openTcp(port) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => resolve({
      send: (b) => sock.write(b),
      onData: (f) => sock.on('data', f),
      onClose: (f) => sock.on('close', f),
      close: () => sock.destroy(),
    }));
    sock.on('error', reject);
  });
}
function openWs(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => resolve({
      send: (b) => ws.send(b),
      onData: (f) => ws.addEventListener('message', (e) => f(Buffer.from(e.data))),
      onClose: (f) => ws.addEventListener('close', f),
      close: () => ws.close(),
    });
    ws.onerror = (e) => reject(new Error('websocket error'));
  });
}

// Read whole messages: returns a function that resolves with the next one.
function reader(pipe) {
  let buf = Buffer.alloc(0);
  let waiting = [];
  let closed = false;
  let handshake = null;
  const pump = () => {
    while (waiting.length) {
      if (handshake === null) {
        if (buf.length < 4) break;
        handshake = buf.subarray(0, 4); buf = buf.subarray(4);
        waiting.shift()(handshake);
        continue;
      }
      let off = 0; const chunks = [];
      let complete = false;
      while (buf.length >= off + 2) {
        const n = buf.readUInt16BE(off);
        if (n === 0) { complete = true; off += 2; break; }
        if (buf.length < off + 2 + n) break;
        chunks.push(buf.subarray(off + 2, off + 2 + n)); off += 2 + n;
      }
      if (!complete) break;
      buf = buf.subarray(off);
      const msg = Buffer.concat(chunks);
      const text = msg.toString('latin1');
      waiting.shift()({ type: SIG[msg[1]] ?? `0x${msg[1]?.toString(16)}`, code: text.match(/Neo\.[A-Za-z.]+/)?.[0], text });
    }
    if (closed) while (waiting.length) waiting.shift()({ type: 'CLOSED' });
  };
  pipe.onData((d) => { buf = Buffer.concat([buf, d]); pump(); });
  pipe.onClose(() => { closed = true; pump(); });
  return () => new Promise((resolve) => { waiting.push(resolve); pump(); });
}

// Authenticate at 4.4 (token in HELLO) or 5.4 (HELLO then LOGON) and run
// `CALL dbms.showCurrentUser()` if that succeeded.
async function rawBolt(open, port, version, token) {
  const pipe = await open(port);
  const next = reader(pipe);
  const v = version === '4.4' ? [0, 0, 4, 4] : [0, 0, 4, 5];
  pipe.send(Buffer.from([0x60, 0x60, 0xb0, 0x17, ...v, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
  const agreed = await next();
  const started = Date.now();
  let auth;
  if (version === '4.4') {
    pipe.send(message(HELLO, [packMap({ user_agent: 'raw/1', ...token })]));
    auth = await next();
  } else {
    pipe.send(message(HELLO, [packMap({ user_agent: 'raw/1', bolt_agent: { product: 'raw/1' } })]));
    const hello = await next();
    if (hello.type !== 'SUCCESS') return { version: [...agreed].join('.'), hello: hello.type, code: hello.code };
    pipe.send(message(LOGON, [packMap(token)]));
    auth = await next();
  }
  const out = { negotiated: `${agreed[3]}.${agreed[2]}`, auth: auth.type, code: auth.code };
  if (auth.type !== 'SUCCESS') { out.ms = Date.now() - started; pipe.close(); return out; }
  pipe.send(message(RUN, [packString('CALL dbms.showCurrentUser() YIELD username RETURN username'), packMap({}), packMap({})]));
  pipe.send(message(PULL, [packMap({})]));
  await next();
  const rec = await next();
  out.username = rec.type === 'RECORD' ? unpackString(Buffer.from(rec.text, 'latin1'), 3) : rec.type;
  pipe.close();
  return out;
}

async function boltAuthChecks(open, port) {
  const tokens = {
    basicRelateviz: { scheme: 'basic', principal: 'relateviz', credentials: TOKEN },
    basicAnyUser: { scheme: 'basic', principal: 'anyone', credentials: TOKEN },
    basicEmptyUser: { scheme: 'basic', principal: '', credentials: TOKEN },
    bearer: { scheme: 'bearer', credentials: TOKEN },
    basicWrong: { scheme: 'basic', principal: 'relateviz', credentials: WRONG },
    none: { scheme: 'none' },
  };
  const r = {};
  for (const version of ['4.4', '5.4']) {
    for (const [name, token] of Object.entries(tokens)) {
      r[`${version} ${name}`] = await rawBolt(open, port, version, token);
    }
  }
  return r;
}

// The pinned Node driver over TCP: what a user-facing client would do.
async function driverChecks(port) {
  const r = {};
  const auths = {
    basicRelateviz: neo4j.auth.basic('relateviz', TOKEN),
    basicEmptyUser: neo4j.auth.basic('', TOKEN),
    bearer: neo4j.auth.bearer(TOKEN),
  };
  for (const [name, auth] of Object.entries(auths)) {
    const driver = neo4j.driver(`bolt://127.0.0.1:${port}`, auth, { maxConnectionPoolSize: 1 });
    try {
      const session = driver.session();
      const res = await session.run('CALL dbms.showCurrentUser() YIELD username RETURN username');
      const other = driver.session();
      const shown = await other.run('SHOW TRANSACTIONS YIELD username RETURN collect(username) AS u').catch((e) => ({ err: e.code }));
      await other.close();
      r[name] = {
        ok: true,
        protocol: (await driver.getServerInfo()).protocolVersion,
        username: res.records[0].get('username'),
        showTransactionsUsernames: shown.err ?? shown.records?.[0]?.get('u'),
      };
      await session.close();
    } catch (e) {
      r[name] = { ok: false, code: e.code };
    }
    await driver.close();
  }
  return r;
}

// ---- Upgrade and origin probes ------------------------------------------

function rawRequest(port, lines) {
  return new Promise((resolve) => {
    const sock = net.connect(port, '127.0.0.1', () => sock.write(lines.join('\r\n') + '\r\n\r\n'));
    let text = '';
    const done = (v) => { sock.destroy(); resolve(v); };
    sock.on('data', (d) => { text += d; if (text.includes('\r\n')) done(text.split('\r\n')[0]); });
    sock.on('close', () => done(text ? text.split('\r\n')[0] : 'closed without a response'));
    sock.on('error', (e) => done(e.code));
    setTimeout(() => done('timeout'), 5000);
  });
}
function upgrade(port, { origin, host }) {
  return rawRequest(port, [
    'GET / HTTP/1.1', `Host: ${host ?? `127.0.0.1:${port}`}`, 'Upgrade: websocket', 'Connection: Upgrade',
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version: 13',
    ...(origin ? [`Origin: ${origin}`] : []),
  ]);
}

async function originChecks(ports) {
  const origins = {
    none: undefined,
    loopback: 'http://localhost:5555',
    neo4jBrowser: 'https://browser.neo4j.io',
    neo4jConsole: 'https://console.neo4j.io',
    foreign: 'https://evil.example',
  };
  const r = { httpPost: {}, httpPreflight: {}, boltUpgrade: {} };
  for (const [name, origin] of Object.entries(origins)) {
    const res = await httpRequest(ports.http, { headers: { authorization: `Bearer ${TOKEN}`, ...(origin ? { origin } : {}) }, body: query('RETURN 1') });
    r.httpPost[name] = res.status;
    if (origin) {
      const pre = await new Promise((resolve) => {
        const req = http.request({ host: '127.0.0.1', port: ports.http, method: 'OPTIONS', path: '/db/neo4j/query/v2',
          headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' } },
        (res) => { res.resume(); resolve({ status: res.statusCode, allowOrigin: res.headers['access-control-allow-origin'] ?? null, allowHeaders: res.headers['access-control-allow-headers'] ?? null }); });
        req.on('error', (e) => resolve(e.code)); req.end();
      });
      r.httpPreflight[name] = pre;
    }
    r.boltUpgrade[name] = await upgrade(ports.bolt, { origin });
  }
  r.httpPostForeignHost = (await httpRequest(ports.http, { headers: { authorization: `Bearer ${TOKEN}`, host: 'evil.example' }, body: query('RETURN 1') })).status;
  r.boltUpgradeForeignHostAndOrigin = await upgrade(ports.bolt, { host: 'evil.example', origin: 'http://evil.example' });
  r.boltUpgradeForeignHostNoOrigin = await upgrade(ports.bolt, { host: 'evil.example' });
  return r;
}

// The prototype passes WsConfig::resolve(&[], true, 0): no WebSocket session
// cap, only the one process-wide accept cap shared with the HTTP listener.
async function capChecks(ports, cap) {
  const held = [];
  for (let i = 0; i < cap + 5; i++) {
    held.push(await openWs(ports.bolt).then(() => 'open', () => 'refused'));
  }
  const httpWhileFull = await httpRequest(ports.http, { headers: { authorization: `Bearer ${TOKEN}` }, body: query('RETURN 1') });
  return {
    accepted: held.filter((h) => h === 'open').length,
    refused: held.filter((h) => h === 'refused').length,
    httpListenerWhileBoltFull: httpWhileFull.status ?? httpWhileFull.error,
  };
}

// ---- Files beside the store ----------------------------------------------

function listing(dir) {
  return fs.readdirSync(dir).sort();
}

async function fileChecks() {
  const r = {};
  for (const mode of ['basic', 'custom', 'resolve']) {
    for (const kind of ['dir', 'rl']) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), `issue11-${mode}-${kind}-`));
      const store = path.join(dir, kind === 'dir' ? 'graph' : 'graph.rl');
      const h = await start(['--store', store, '--auth', mode, '--secret', TOKEN, '--http', '0', '--bolt', '0']);
      // A write, so the store is materialised on disk.
      const authz = mode === 'resolve' ? null : (mode === 'basic' ? basic('relateviz', TOKEN) : `Bearer ${TOKEN}`);
      const w = authz ? await httpRequest(h.ports.http, { headers: { authorization: authz }, body: query('CREATE (:F)') }) : { status: 'skipped' };
      stop(h);
      const files = listing(dir);
      const token = files.find((f) => f.endsWith('.auth-token'));
      r[`${mode} ${kind}`] = {
        write: w.status,
        besideStore: files,
        tokenFileMode: token ? (fs.statSync(path.join(dir, token)).mode & 0o777).toString(8) : null,
        banner: h.banner.map((l) => l.replace(/[0-9a-f]{32}/g, '<token>').replace(dir, '<dir>')),
      };
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  if (RELATE) {
    // Reference: `relate serve` with and without --auth.
    for (const withAuth of [false, true]) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'issue11-serve-'));
      const store = path.join(dir, 'graph');
      const args = ['serve', '--database', store, '--http', '17474', ...(withAuth ? ['--auth', `u:${TOKEN}`] : [])];
      const env = { ...process.env };
      delete env.RELATE_AUTH;
      const child = spawn(RELATE, args, { stdio: ['ignore', 'pipe', 'pipe'], env });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (out += d));
      const exited = new Promise((res) => child.on('exit', res));
      await new Promise((res) => setTimeout(res, 2500));
      child.kill('SIGINT');
      await exited;
      const banner = out.split('\n').filter((l) => /auth/i.test(l)).map((l) => l.replace(/[0-9a-f]{32}/g, '<token>').replace(/\/tmp\/[^/]+\//g, '<dir>/'));
      r[`relate serve ${withAuth ? '--auth u:p' : 'no --auth'}`] = { besideStore: listing(dir), banner };
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  return r;
}

// ---- Browser -------------------------------------------------------------

async function browserChecks(ports) {
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { return 'playwright not available'; }
  const driverJs = fs.readFileSync(require.resolve('neo4j-driver/lib/browser/neo4j-web.min.js'));
  const server = http.createServer((req, res) => {
    if (req.url === '/neo4j-web.min.js') { res.setHeader('content-type', 'text/javascript'); return res.end(driverJs); }
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><script src="/neo4j-web.min.js"></script>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const page_origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(page_origin + '/');
  const out = await page.evaluate(async ({ ports, token }) => {
    const r = {};
    const bolt = async (port, auth) => {
      const driver = neo4j.driver(`bolt://127.0.0.1:${port}`, auth, { maxConnectionPoolSize: 1 });
      try {
        const s = driver.session();
        const res = await s.run('CALL dbms.showCurrentUser() YIELD username RETURN username');
        const info = await driver.getServerInfo();
        await s.close();
        return { ok: true, protocol: info.protocolVersion, username: res.records[0].get('username') };
      } catch (e) { return { ok: false, code: e.code }; } finally { await driver.close(); }
    };
    for (const [name, port] of Object.entries({ listener: ports.bolt, handoff: ports.handoffBolt })) {
      r[`bolt ${name} basic('', token)`] = await bolt(port, neo4j.auth.basic('', token));
      r[`bolt ${name} basic('relateviz', token)`] = await bolt(port, neo4j.auth.basic('relateviz', token));
      r[`bolt ${name} bearer(token)`] = await bolt(port, neo4j.auth.bearer(token));
    }
    const fetchQ = async (port, authorization) => {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/db/neo4j/query/v2`, {
          method: 'POST', headers: { 'content-type': 'application/json', authorization }, body: JSON.stringify({ statement: 'RETURN 1 AS n' }) });
        return res.status;
      } catch (e) { return String(e); }
    };
    for (const [name, port] of Object.entries({ listener: ports.http, handoff: ports.handoffHttp })) {
      r[`http ${name} Bearer`] = await fetchQ(port, `Bearer ${token}`);
      r[`http ${name} Basic(':' + token)`] = await fetchQ(port, 'Basic ' + btoa(':' + token));
    }
    return r;
  }, { ports, token: TOKEN });
  await browser.close();
  server.close();
  return { pageOrigin: 'http://127.0.0.1:<port>', ...out };
}

// ---- Main ---------------------------------------------------------------

(async () => {
  record('environment', {
    relateRevision: '682272563ce1a125d546cf79f102530ffff7ea70',
    node: process.version,
    neo4jDriver: require('neo4j-driver/package.json').version,
    os: `${os.type()} ${os.release()}`,
  });

  for (const mode of process.env.ONLY === 'files' ? [] : ['basic', 'custom']) {
    const h = await start(['--auth', mode, '--secret', TOKEN, '--http', '0', '--bolt', '0', '--handoff-http', '0', '--handoff-bolt', '0']);
    record(`${mode}: http listener`, await httpAuthChecks(h.ports.http, mode));
    record(`${mode}: http hand-off`, await httpAuthChecks(h.ports.handoffHttp, mode));
    record(`${mode}: http transaction across credential forms`, await httpTxChecks(h.ports.http, mode));
    record(`${mode}: bolt listener, raw over TCP`, await boltAuthChecks(openTcp, h.ports.bolt));
    record(`${mode}: bolt listener, raw over WebSocket`, await boltAuthChecks(openWs, h.ports.bolt));
    record(`${mode}: bolt hand-off, raw over WebSocket`, await boltAuthChecks(openWs, h.ports.handoffBolt));
    record(`${mode}: node driver over TCP`, await driverChecks(h.ports.bolt));
    record(`${mode}: browser driver and fetch`, await browserChecks(h.ports));
    if (mode === 'custom') record('custom: optional listener origin policy (prototype configuration)', await originChecks(h.ports));
    stop(h);
  }

  if (process.env.ONLY !== 'files') {
  const capped = await start(['--auth', 'custom', '--secret', TOKEN, '--http', '0', '--bolt', '0', '--cap', '8']);
  record('custom: WebSocket sessions with the shared accept cap set to 8 and no WebSocket cap', await capChecks(capped.ports, 8));
  stop(capped);
  }

  record('files beside the store', await fileChecks());

  fs.mkdirSync(path.join(__dirname, '..', 'evidence'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, '..', 'evidence', 'results.json'), JSON.stringify(results, null, 2) + '\n');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  for (const c of children) c.kill('SIGKILL');
  process.exit(1);
});
