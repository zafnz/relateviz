// Issue #14 checks. Starts `relate serve` (direct) and the embedded host
// (`transport-behaviour`, private listeners and in-process), runs the checks
// and writes evidence/results.json.
//
//   RELATE=/path/to/relate BIN=$CARGO_TARGET_DIR/release/transport-behaviour \
//     NODE_PATH=/path/to/playwright/node_modules \
//     timeout 900 node scripts/run-checks.js [section ...]
//
// Sections: browser, retry408, origin, bolt44, idle. All by default. Every database
// is `:memory:`. Ports used: 7574-7576, 7787-7789 and 8000 (never bound:
// the page is served by Playwright's request routing).

'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');
const neo4j = require('neo4j-driver');

const RELATE = process.env.RELATE;
const BIN = process.env.BIN;
const USER = 'relateviz';
const PASSWORD = 'phase0-test-only';
const SESSION = { 'x-relateviz-session': 'test-token' };
const OUT = path.join(__dirname, '..', 'evidence', 'results.json');
const results = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};
const save = () => fs.writeFileSync(OUT, JSON.stringify(results, null, 2) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DRIVER_JS = fs.readFileSync(require.resolve('neo4j-driver/lib/browser/neo4j-web.min.js'), 'utf8');
const CHECKS_JS = fs.readFileSync(path.join(__dirname, 'page-checks.js'), 'utf8');
const PAGE = '<!doctype html><meta charset="utf-8"><script src="neo4j-web.min.js"></script><script src="page-checks.js"></script>';
const FILES = { 'index.html': PAGE, 'neo4j-web.min.js': DRIVER_JS, 'page-checks.js': CHECKS_JS };
const STATIC_DIR = fs.mkdtempSync(path.join(require('os').tmpdir(), 'issue14-'));
for (const [name, body] of Object.entries(FILES)) fs.writeFileSync(path.join(STATIC_DIR, name), body);
// Chromium resolves static.test to loopback, so a page can have a
// non-loopback origin while being served locally.
const CHROMIUM_ARGS = ['--host-resolver-rules=MAP static.test 127.0.0.1'];

/** A plain static server for the page, as any static host would serve it. */
function staticServer(port) {
  const server = require('http').createServer((req, res) => {
    const name = new URL(req.url, 'http://x').pathname.replace('/issue14/', '');
    if (!FILES[name]) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': name.endsWith('.js') ? 'text/javascript' : 'text/html' }).end(FILES[name]);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

function waitFor(child, pattern, label) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const onData = (d) => {
      buf += d;
      const m = buf.match(pattern);
      if (m) resolve(m);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => reject(new Error(`${label} exited ${code}: ${buf}`)));
  });
}

async function relateServe(httpPort, boltPort, extra = []) {
  const child = spawn(RELATE, [
    'serve', '--database', ':memory:', '--http', String(httpPort), '--bolt', String(boltPort),
    '--auth', `${USER}:${PASSWORD}`, '--query-timeout-secs', '2', ...extra,
  ]);
  const ready = async () => {
    for (let i = 0; i < 100; i++) {
      try {
        await fetch(`http://127.0.0.1:${httpPort}/`);
        return;
      } catch (_) {
        await sleep(100);
      }
    }
    throw new Error('relate serve did not start');
  };
  await ready();
  return { child, http: `http://127.0.0.1:${httpPort}`, bolt: `bolt://127.0.0.1:${boltPort}` };
}

/** The embedded host. `env` selects the front server's connection handling:
 * NO_KEEP_ALIVE=1 closes the browser's connection after every response, as
 * `relate serve` does; KEEP_ALIVE_AFTER_UPSTREAM_CLOSE=1 also drops the
 * upstream's `Connection: close` (the issue #10 and #13 harnesses did). */
async function embedded(mode, env = {}) {
  const child = spawn(BIN, ['--mode', mode, '--statement-timeout-secs', '2', '--static', STATIC_DIR], {
    env: { ...process.env, ...env },
  });
  const trace = [];
  child.stderr.on('data', (d) => trace.push(...String(d).split('\n').filter((l) => l.startsWith('TRACE /db/'))));
  const m = await waitFor(child, /READY (http:\/\/\S+)\//, 'embedded host');
  const front = m[1];
  return { child, trace, http: front, bolt: front.replace('http:', 'bolt:') };
}

const stop = (s) => s.child.kill('SIGTERM');

/** Open the test page at `origin`. With `fulfil`, Playwright answers the
 * page's requests itself instead of a server, so Chromium cannot place the
 * page on a local address and treats it as a public page. */
async function withPage(browser, origin, fn, fulfil = false) {
  const page = await browser.newPage();
  const log = [];
  page.on('console', (m) => log.push(`${m.type()}: ${m.text()}`.slice(0, 400)));
  if (fulfil) {
    await page.route(origin + '/issue14/**', (route) => {
      const name = new URL(route.request().url()).pathname.replace('/issue14/', '');
      return route.fulfill({ contentType: name.endsWith('.js') ? 'text/javascript' : 'text/html', body: FILES[name] });
    });
  }
  await page.goto(origin + '/issue14/index.html');
  await page.waitForFunction(() => window.issue14 && window.neo4j);
  try {
    return await fn(page, log);
  } finally {
    await page.close();
  }
}

// ------------------------------------------------------------- sections

async function browserSection(chromium) {
  const direct = await relateServe(7574, 7787);
  const tcp = await embedded('tcp', { NO_KEEP_ALIVE: '1' });
  const inproc = await embedded('inproc', { NO_KEEP_ALIVE: '1' });
  const site = await staticServer(8000);
  const browser = await chromium.launch({ args: CHROMIUM_ARGS });
  const out = {};
  try {
    const targets = [
      // A static page on a loopback origin, connecting straight to `relate serve`.
      { name: 'direct', origin: 'http://127.0.0.1:8000', http: direct.http, headers: {}, bolt: direct.bolt },
      // The page served by the front server; database traffic is same-origin.
      { name: 'embedded-private-listeners', origin: tcp.http, http: '', headers: SESSION, bolt: tcp.bolt },
      { name: 'embedded-in-process', origin: inproc.http, http: '', headers: SESSION, bolt: inproc.bolt },
    ];
    for (const t of targets) {
      out[t.name] = await withPage(browser, t.origin, (page) =>
        page.evaluate((target) => window.issue14.run(target), { ...t, user: USER, password: PASSWORD })
      );
      console.log('browser', t.name, 'done');
    }
  } finally {
    await browser.close();
    [direct, tcp, inproc].forEach(stop);
    site.close();
  }
  results.browser = out;
}

/** Chromium resends a request that gets 408 on a reused keep-alive
 * connection. Count how often the server sees one timed-out statement. */
async function retry408Section(chromium) {
  const configs = [
    ['keep-alive, upstream Connection: close dropped', { KEEP_ALIVE_AFTER_UPSTREAM_CLOSE: '1' }],
    ['keep-alive, upstream Connection: close passed on', {}],
    ['no keep-alive', { NO_KEEP_ALIVE: '1' }],
  ];
  const browser = await chromium.launch({ args: CHROMIUM_ARGS });
  const out = {};
  try {
    for (const [name, env] of configs) {
      const host = await embedded('tcp', env);
      try {
        const client = await withPage(browser, host.http, (page) =>
          page.evaluate(async () => {
            const S = 'UNWIND range(1,20000) AS a UNWIND range(1,20000) AS b RETURN count(*) AS n';
            const call = async (body) => {
              const t = performance.now();
              const r = await fetch('/db/neo4j/query/v2', {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept: 'application/json', authorization: 'Basic ' + btoa('relateviz:phase0-test-only'), 'x-relateviz-session': 'test-token' },
                body: JSON.stringify(body),
              });
              await r.text();
              return [r.status, Math.round(performance.now() - t)];
            };
            return [await call({ statement: 'RETURN 1' }), await call({ statement: S, maxExecutionTime: 1 }), await call({ statement: S, maxExecutionTime: 1 }), await call({ statement: 'RETURN 1' })];
          })
        );
        await sleep(200);
        out[name] = { client, serverSaw: host.trace.slice() };
      } finally {
        stop(host);
      }
    }
  } finally {
    await browser.close();
  }
  results.retry408 = out;
}

async function originSection(chromium) {
  const STATIC = 'http://static.test:8000';
  const plain = await relateServe(7575, 7788);
  const allowed = await relateServe(7576, 7789, ['--origin', STATIC, '--ws-allow-origin', STATIC]);
  const site = await staticServer(8000);
  const browser = await chromium.launch({ args: CHROMIUM_ARGS });
  const out = {};
  try {
    const cases = [
      { name: 'loopback-page-default-server', origin: 'http://127.0.0.1:8000', server: plain },
      { name: 'non-loopback-page-default-server', origin: STATIC, server: plain },
      { name: 'non-loopback-page-allowlisted', origin: STATIC, server: allowed },
      // The same page and server, with the page placed in the public address
      // space (as a page on a real public host would be).
      { name: 'public-page-allowlisted-loopback-server', origin: STATIC, server: allowed, fulfil: true },
    ];
    for (const c of cases) {
      out[c.name] = await withPage(browser, c.origin, async (page, log) => {
        const r = await page.evaluate(
          (t) => window.issue14.originChecks(t),
          { http: c.server.http, headers: {}, bolt: c.server.bolt, user: USER, password: PASSWORD }
        );
        r.console = log.filter((l) => /CORS|Origin|WebSocket|blocked|address space/i.test(l));
        return r;
      }, c.fulfil);
    }
    // What the servers answer, without a browser enforcing CORS.
    const raw = async (server, origin, method, extraHeaders = {}) => {
      const res = await fetch(server.http + '/db/neo4j/query/v2/tx/tx-0', {
        method,
        headers: { origin, ...extraHeaders },
      });
      const h = {};
      for (const k of ['access-control-allow-origin', 'access-control-allow-methods', 'access-control-allow-headers']) {
        if (res.headers.get(k)) h[k] = res.headers.get(k);
      }
      return { status: res.status, headers: h, body: (await res.text()).slice(0, 200) };
    };
    out.preflight = {
      deleteFromLoopback: await raw(plain, 'http://127.0.0.1:8000', 'OPTIONS', {
        'access-control-request-method': 'DELETE',
        'access-control-request-headers': 'authorization',
      }),
      deleteFromAllowlisted: await raw(allowed, STATIC, 'OPTIONS', {
        'access-control-request-method': 'DELETE',
        'access-control-request-headers': 'authorization',
      }),
      postFromNonAllowlisted: await raw(plain, STATIC, 'POST', {
        authorization: 'Basic ' + Buffer.from(`${USER}:${PASSWORD}`).toString('base64'),
        'content-type': 'application/json',
      }),
    };
  } finally {
    await browser.close();
    [plain, allowed].forEach(stop);
    site.close();
  }
  results.origin = out;
}

/** A TCP relay that rewrites the client's four version proposals to one
 * proposal of Bolt 4.4, as a client or server limited to 4.4 would leave
 * them. Everything after the handshake passes through unchanged. */
function bolt44Relay(target) {
  const server = net.createServer((client) => {
    const upstream = net.connect(target);
    let head = Buffer.alloc(0);
    const onHead = (d) => {
      head = Buffer.concat([head, d]);
      if (head.length < 20) return;
      client.off('data', onHead);
      const rewritten = Buffer.from(head);
      rewritten.fill(0, 4, 20);
      rewritten.writeUInt32BE(0x00000404, 4);
      upstream.write(rewritten);
      client.pipe(upstream);
    };
    client.on('data', onHead);
    upstream.pipe(client);
    const close = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on('error', close);
    upstream.on('error', close);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/** The adapter-side check: refuse anything below Bolt 5. */
async function requireBolt5(driver) {
  const info = await driver.getServerInfo();
  if (info.protocolVersion < 5) {
    throw new Error(`The server negotiated Bolt ${info.protocolVersion}; RelateViz needs Bolt 5 or later for element IDs.`);
  }
  return info.protocolVersion;
}

async function bolt44Section() {
  const direct = await relateServe(7574, 7787);
  const relay = await bolt44Relay({ host: '127.0.0.1', port: 7787 });
  const out = {};
  const auth = neo4j.auth.basic(USER, PASSWORD);
  try {
    // A fresh database at 4.4: the first node and the first relationship
    // both have numeric id 0, and the driver gives both element ID "0".
    {
      const driver = neo4j.driver(`bolt://127.0.0.1:${relay.address().port}`, auth, { disableLosslessIntegers: true });
      const session = driver.session();
      const fresh = await session.run('CREATE (n:Fresh)-[x:FRESH]->(m:Fresh) RETURN n, x, m');
      const rec = fresh.records[0];
      out.collisionAt44 = {
        nodeIds: [rec.get('n').identity, rec.get('m').identity],
        nodeElementIds: [rec.get('n').elementId, rec.get('m').elementId],
        relId: rec.get('x').identity,
        relElementId: rec.get('x').elementId,
      };
      await session.close();
      await driver.close();
    }
    for (const [name, url] of [
      ['negotiated', direct.bolt],
      ['limited-to-4.4', `bolt://127.0.0.1:${relay.address().port}`],
    ]) {
      const driver = neo4j.driver(url, auth, { disableLosslessIntegers: true });
      const r = {};
      r.serverInfo = await driver.getServerInfo();
      try {
        r.requireBolt5 = { ok: true, version: await requireBolt5(driver) };
      } catch (e) {
        r.requireBolt5 = { ok: false, message: e.message };
      }
      const session = driver.session();
      await session.run('MATCH (n) DETACH DELETE n');
      const created = await session.run(
        'CREATE (a:Probe {name: "a"})-[r:LINK]->(b:Probe {name: "b"}) ' +
          'RETURN a, r, b, elementId(a) AS aId, elementId(r) AS rId'
      );
      const rec = created.records[0];
      const a = rec.get('a');
      const rel = rec.get('r');
      r.entities = {
        nodeIdentity: a.identity,
        nodeElementId: a.elementId,
        relIdentity: rel.identity,
        relElementId: rel.elementId,
        relStartNodeElementId: rel.startNodeElementId,
        serverNodeElementId: rec.get('aId'),
        serverRelElementId: rec.get('rId'),
      };
      // Look the node up again by the element ID the driver gave us.
      const found = await session.run('MATCH (n) WHERE elementId(n) = $id RETURN n.name AS name', { id: a.elementId });
      r.lookupByDriverElementId = found.records.map((x) => x.get('name'));
      const foundRel = await session.run('MATCH ()-[x]->() WHERE elementId(x) = $id RETURN type(x) AS t', { id: rel.elementId });
      r.relLookupByDriverElementId = foundRel.records.map((x) => x.get('t'));
      await session.close();
      await driver.close();
      out[name] = r;
    }
  } finally {
    relay.close();
    stop(direct);
  }
  results.bolt44 = out;
}

async function idleSection() {
  const direct = await relateServe(7574, 7787);
  const tcp = await embedded('tcp', { NO_KEEP_ALIVE: '1' });
  const auth = 'Basic ' + Buffer.from(`${USER}:${PASSWORD}`).toString('base64');
  const post = async (base, headers, p, body, method = 'POST') => {
    const res = await fetch(base + '/db/neo4j/query/v2' + p, {
      method,
      headers: { 'content-type': 'application/json', accept: 'application/json', authorization: auth, ...headers },
      body: method === 'DELETE' ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (_) {}
    return { status: res.status, errors: json && json.errors, transaction: json && json.transaction, values: json && json.data ? json.data.values : undefined };
  };
  const out = {};
  try {
    const httpTargets = [
      ['direct', direct.http, {}],
      ['embedded-private-listeners', tcp.http, SESSION],
    ];
    const began = {};
    for (const [name, base, headers] of httpTargets) {
      began[name] = await post(base, headers, '/tx', { statement: 'CREATE (:Idle) RETURN 1' });
    }
    // Bolt: a transaction left open for the same time.
    const driver = neo4j.driver(direct.bolt, neo4j.auth.basic(USER, PASSWORD), { disableLosslessIntegers: true });
    const session = driver.session();
    const tx = session.beginTransaction();
    await tx.run('CREATE (:IdleBolt) RETURN 1');
    const startedAt = Date.now();
    await sleep(65_000);
    out.waitedSeconds = Math.round((Date.now() - startedAt) / 1000);
    for (const [name, base, headers] of httpTargets) {
      const id = began[name].transaction.id;
      out[name] = {
        begin: began[name],
        runAfterIdle: await post(base, headers, `/tx/${id}`, { statement: 'RETURN 1' }),
        commitAfterIdle: await post(base, headers, `/tx/${id}/commit`, {}),
        rollbackAfterIdle: await post(base, headers, `/tx/${id}`, null, 'DELETE'),
        writeVisible: await post(base, headers, '', { statement: 'MATCH (n:Idle) RETURN count(n) AS n' }),
      };
    }
    const bolt = {};
    try {
      await tx.run('RETURN 1');
      bolt.runAfterIdle = 'ok';
      await tx.commit();
      bolt.commitAfterIdle = 'ok';
    } catch (e) {
      bolt.error = { code: e.code, message: e.message };
    }
    await session.close();
    const s2 = driver.session();
    bolt.writeVisible = (await s2.run('MATCH (n:IdleBolt) RETURN count(n) AS n')).records[0].get('n');
    await s2.close();
    await driver.close();
    out.bolt = bolt;
  } finally {
    [direct, tcp].forEach(stop);
  }
  results.idle = out;
}

(async () => {
  const sections = process.argv.slice(2);
  const want = (s) => sections.length === 0 || sections.includes(s);
  const relateVersion = require('child_process').execFileSync(RELATE, ['--version']).toString().split('\n')[0];
  results.environment = {
    relate: `${relateVersion}, main at 682272563ce1a125d546cf79f102530ffff7ea70`,
    driver: require('neo4j-driver/package.json').version,
    node: process.version,
  };
  let chromium;
  if (want('browser') || want('origin') || want('retry408')) {
    chromium = require('playwright').chromium;
    const b = await chromium.launch();
    results.environment.chromium = b.version();
    await b.close();
  }
  if (want('browser')) await browserSection(chromium), save();
  if (want('retry408')) await retry408Section(chromium), save();
  if (want('origin')) await originSection(chromium), save();
  if (want('bolt44')) await bolt44Section(), save();
  if (want('idle')) await idleSection(), save();
  save();
  console.log('wrote', OUT);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
