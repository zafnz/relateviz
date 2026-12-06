// Issue #13 checks. Starts the harness (`server-limits serve`) in the
// configurations under test and writes evidence/results.json.
//
//   BIN=.../server-limits STORE=/path/to/fixture-dir STORE_RL=/path/to/fixture.rl \
//     WORK=/tmp/scratch timeout 1800 node scripts/run-checks.js [section ...]
//
// Sections: queries, timeouts, caps, exit. All by default. STORE and STORE_RL
// are never written: every section works on a fresh copy under WORK.

'use strict';
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');
const neo4j = require('neo4j-driver');

const BIN = process.env.BIN;
const STORE = process.env.STORE;
const STORE_RL = process.env.STORE_RL;
const WORK = process.env.WORK;
const AUTH = 'Basic ' + Buffer.from('relateviz:phase0-test-only').toString('base64');
const OUT = path.join(__dirname, '..', 'evidence', 'results.json');
const results = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const save = () => fs.writeFileSync(OUT, JSON.stringify(results, null, 2) + '\n');

function copyStore(src, name) {
  // A `.rl` bundle is recognised by its extension.
  const dst = path.join(WORK, src.endsWith('.rl') ? `${name}.rl` : name);
  fs.rmSync(dst, { recursive: true, force: true });
  execFileSync('cp', ['-a', src, dst]);
  return dst;
}

/** Start `server-limits serve` and resolve once it prints READY. */
function serve(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(BIN, ['serve', ...args], { env: { ...process.env, ...env } });
    const info = { child, lines: [] };
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        info.lines.push(line);
        const m = line.match(/^(READY|EXTRA_HTTP|EXTRA_BOLT|PRIVATE_HTTP|PRIVATE_BOLT) (\S+)/);
        if (m) info[m[1]] = m[2];
        if (m && m[1] === 'READY') resolve(info);
      }
    });
    child.stderr.on('data', (d) => (info.stderr = (info.stderr || '') + d));
    child.on('exit', (code) => {
      info.code = code;
      reject(new Error(`serve exited ${code}: ${info.stderr || ''}`));
    });
    info.exited = new Promise((r) => child.on('exit', (code) => r(code)));
  });
}

async function stop(info) {
  info.child.kill('SIGTERM');
  await info.exited;
}

/** One auto-commit statement through the front server, as the page sends it. */
async function http(front, statement, extra = {}) {
  const t = Date.now();
  try {
    const res = await fetch(new URL('/db/neo4j/query/v2', front), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: AUTH,
        'x-relateviz-session': 'test-token',
      },
      body: JSON.stringify({ statement, ...extra }),
    });
    const text = await res.text();
    const out = { status: res.status, ms: Date.now() - t };
    if (res.headers.get('x-relateviz-proxy-error')) out.proxyError = text;
    try {
      const body = JSON.parse(text);
      if (body.data) out.rows = body.data.values.length;
      if (body.errors) out.errors = body.errors;
    } catch {
      if (!out.proxyError) out.body = text.slice(0, 200);
    }
    return out;
  } catch (e) {
    return { fetchError: String(e.cause || e), ms: Date.now() - t };
  }
}

async function bolt(driver, statement, config = {}) {
  const t = Date.now();
  const session = driver.session();
  try {
    const r = await session.run(statement, {}, config);
    return { rows: r.records.length, ms: Date.now() - t };
  } catch (e) {
    return { code: e.code, message: String(e.message).slice(0, 200), ms: Date.now() - t };
  } finally {
    await session.close();
  }
}

const driverFor = (url) =>
  neo4j.driver(url, neo4j.auth.basic('relateviz', 'phase0-test-only'), {
    maxConnectionPoolSize: 4,
    connectionAcquisitionTimeout: 5000,
    connectionTimeout: 5000,
  });

// -------------------------------------------------------------- queries

// Representative V2 discovery and layout queries (PHASE0.md D01-D13 and the
// explorer's first steps).
const QUERIES = {
  D01_labels: 'CALL db.labels()',
  D02_relationshipTypes: 'CALL db.relationshipTypes()',
  D03_propertyKeys: 'CALL db.propertyKeys()',
  D04_nodeTypeProperties: 'CALL db.schema.nodeTypeProperties()',
  D05_relTypeProperties: 'CALL db.schema.relTypeProperties()',
  D06_visualization_false: 'CALL db.schema.visualization(false)',
  D06_visualization_default: 'CALL db.schema.visualization()',
  D09_indexes: 'SHOW INDEXES YIELD *',
  D10_constraints: 'SHOW CONSTRAINTS YIELD *',
  nodeCount: 'MATCH (n) RETURN count(n) AS n',
  relationshipCount: 'MATCH ()-[r]->() RETURN count(r) AS n',
  D12_labelSetCounts: 'MATCH (n) RETURN labels(n) AS labels, count(*) AS count',
  labelCounts: 'MATCH (n) UNWIND labels(n) AS label RETURN label, count(*) AS count',
  D13_endpointCounts:
    'MATCH (a)-[r]->(b) RETURN labels(a) AS source, type(r) AS relationship, labels(b) AS target, count(*) AS count',
  propertySample:
    'MATCH (n) WITH n LIMIT 10000 UNWIND keys(n) AS key RETURN labels(n) AS labels, key, count(*) AS count',
  expandOneNode: 'MATCH (n:Person {id: 12345})-[r]-(m) RETURN n, r, m',
  expandTwoHops: 'MATCH p = (n:Person {id: 12345})-[*1..2]-(m) RETURN p LIMIT 300',
  layoutSample: 'MATCH (a)-[r]->(b) RETURN a, r, b LIMIT 1000',
  layoutLabel: 'MATCH (a:Company)<-[r:WORKS_AT]-(b) RETURN a, r, b LIMIT 2000',
  unboundedNodes: 'MATCH (n) RETURN n LIMIT 25000',
};

async function queries() {
  const store = copyStore(STORE, 'queries-dir');
  const s = await serve(['--store', store, '--mode', 'tcp']);
  const driver = driverFor(s.PRIVATE_BOLT);
  const out = {};
  try {
    for (const [name, q] of Object.entries(QUERIES)) {
      out[name] = { http: await http(s.READY, q), bolt: await bolt(driver, q) };
      console.log(name, JSON.stringify(out[name]));
    }
  } finally {
    await driver.close();
    await stop(s);
  }
  // QUERIES_KEY keeps runs against different fixtures apart.
  results[process.env.QUERIES_KEY || 'queries'] = { fixture: process.env.FIXTURE, statementTimeoutSecs: 30, results: out };
  save();
}

// -------------------------------------------------------------- timeouts

const SLOW = 'UNWIND range(1, 2000000000) AS x RETURN count(x)';

async function timeouts() {
  const out = {};
  for (const mode of ['tcp', 'inproc']) {
    const s = await serve(['--store', ':memory:', '--mode', mode, '--bolt', '0']);
    const driver = driverFor(s.EXTRA_BOLT);
    try {
      out[mode] = {
        httpRequestBudget: await http(s.READY, SLOW, { maxExecutionTime: 0.5 }),
        httpServerDefault30s: mode === 'tcp' ? await http(s.READY, SLOW) : 'not repeated',
        httpLongerBudget: await http(s.READY, 'UNWIND range(1, 20000000) AS x RETURN count(x)', {
          maxExecutionTime: 60,
        }),
        boltRequestBudget: await bolt(driver, SLOW, { timeout: 500 }),
        boltServerDefault30s: mode === 'tcp' ? await bolt(driver, SLOW) : 'not repeated',
        boltAfterTimeout: await bolt(driver, 'RETURN 1'),
      };
    } finally {
      await driver.close();
      await stop(s);
    }
    console.log(mode, JSON.stringify(out[mode]));
  }
  results.timeouts = out;
  save();
}

// -------------------------------------------------------------- caps

/** Open `n` raw TCP connections and hold them; report how many the server
 * closed within a second (over-cap connections are accepted then closed). */
async function hold(url, n, boltHandshake) {
  const { hostname, port } = new URL(url);
  const sockets = [];
  for (let i = 0; i < n; i++) {
    const sock = net.connect(Number(port), hostname);
    sock.closedByServer = false;
    sock.on('end', () => (sock.closedByServer = true));
    sock.on('close', () => (sock.closedByServer = true));
    sock.on('error', () => (sock.closedByServer = true));
    sock.on('data', () => (sock.answered = true));
    await new Promise((r) => sock.once('connect', r));
    if (boltHandshake) sock.write(Buffer.from([0x60, 0x60, 0xb0, 0x17, 0, 4, 4, 5, 0, 0, 4, 4, 0, 0, 0, 0, 0, 0, 0, 0]));
    sockets.push(sock);
  }
  await sleep(1000);
  return {
    sockets,
    open: () => sockets.filter((s) => !s.closedByServer).length,
    closeAll: () => sockets.forEach((s) => s.destroy()),
  };
}

/** A Bolt WebSocket session opened through the front server, as the page's
 * driver opens one: report whether the Bolt handshake is answered. */
function uiBolt(front) {
  return new Promise((resolve) => {
    const t = Date.now();
    const ws = new WebSocket(front.replace('http://', 'ws://'));
    ws.binaryType = 'arraybuffer';
    const done = (v) => {
      try {
        ws.close();
      } catch {}
      resolve({ ...v, ms: Date.now() - t });
    };
    ws.onopen = () => ws.send(new Uint8Array([0x60, 0x60, 0xb0, 0x17, 0, 4, 4, 5, 0, 0, 4, 4, 0, 0, 0, 0, 0, 0, 0, 0]));
    ws.onmessage = (m) => done({ ok: true, version: Array.from(new Uint8Array(m.data)).join('.') });
    ws.onerror = (e) => done({ ok: false, error: String(e.message || e.type) });
    ws.onclose = (e) => done({ ok: false, closed: e.code });
    setTimeout(() => done({ ok: false, error: 'no answer in 5 s' }), 5000);
  });
}

async function probeUi(front) {
  return { http: await http(front, 'RETURN 1'), bolt: await uiBolt(front) };
}

async function caps() {
  const out = {};
  const configs = {
    prototype_tcp_sharedCap: ['--mode', 'tcp', '--caps', 'shared'],
    tcp_separateCaps: ['--mode', 'tcp', '--caps', 'separate'],
    inproc_separateCaps: ['--mode', 'inproc', '--caps', 'separate'],
  };
  for (const [name, args] of Object.entries(configs)) {
    const s = await serve(['--store', ':memory:', '--http', '0', '--bolt', '0', ...args]);
    const r = { before: await probeUi(s.READY) };
    try {
      // 128 idle sockets on the optional HTTP listener: no request is sent.
      let h = await hold(s.EXTRA_HTTP, 128, false);
      r.idleHttp = { held: h.open(), ui: await probeUi(s.READY) };
      await sleep(11000); // past upstream's 10 s header deadline
      r.idleHttpAfter11s = { held: h.open(), ui: await probeUi(s.READY) };
      h.closeAll();
      await sleep(500);
      // 128 Bolt connections on the optional Bolt listener, handshake done and idle.
      h = await hold(s.EXTRA_BOLT, 128, true);
      r.idleBolt = { held: h.open(), ui: await probeUi(s.READY) };
      const extra = await hold(s.EXTRA_BOLT, 1, true);
      r.idleBolt.extra129thOpen = extra.open();
      await sleep(11000);
      r.idleBoltAfter11s = { held: h.open(), ui: await probeUi(s.READY) };
      extra.closeAll();
      h.closeAll();
      await sleep(500);
      r.after = await probeUi(s.READY);
    } finally {
      await stop(s);
    }
    out[name] = r;
    console.log(name, JSON.stringify(r));
  }
  results.caps = out;
  save();
}

// -------------------------------------------------------------- exit

function reopen(store) {
  const line = execFileSync(BIN, ['reopen', store], { encoding: 'utf8', timeout: 600000 }).trim();
  return Object.fromEntries(
    line
      .replace(/^REOPEN /, '')
      .split(' ')
      .map((kv) => kv.split('='))
  );
}

async function writeSession(src, name, extraArgs, env, idleMs) {
  const store = copyStore(src, name);
  const t = Date.now();
  const s = await serve(['--store', store, '--write-load', '10000', ...extraArgs], env);
  const load = s.lines.find((l) => l.startsWith('WRITE_LOAD'));
  if (idleMs) await sleep(idleMs);
  const signalled = Date.now();
  s.child.kill('SIGTERM');
  await s.exited;
  return {
    sessionSeconds: (signalled - t) / 1000,
    writeLoad: load,
    exitLine: s.lines.find((l) => l.startsWith('EXIT')),
    exitMs: Date.now() - signalled,
    reopen: reopen(store),
  };
}

async function exit() {
  const out = {};
  for (const [kind, src] of [
    ['directory', STORE],
    ['rl', STORE_RL],
  ]) {
    out[kind] = {
      baselineReopen: reopen(copyStore(src, `baseline-${kind}`)),
      noCheckpoint: await writeSession(src, `nockpt-${kind}`, [], {}),
      checkpointIfPending: await writeSession(src, `ckpt-${kind}`, ['--checkpoint-on-exit'], {}),
      noCheckpointAfterTimedCheckpoint: await writeSession(
        src,
        `timed-${kind}`,
        [],
        { RELATE_CHECKPOINT_INTERVAL_SECS: '5' },
        15000
      ),
      readOnlyCheckpointOnExit: await (async () => {
        const store = copyStore(src, `ro-${kind}`);
        const s = await serve(['--store', store, '--read-only', '--checkpoint-on-exit']);
        const t = Date.now();
        await stop(s);
        return { exitLine: s.lines.find((l) => l.startsWith('EXIT')), exitMs: Date.now() - t };
      })(),
    };
    console.log(kind, JSON.stringify(out[kind]));
  }
  results.exit = { commitsPerSession: 10000, results: out };
  save();
}

(async () => {
  results.environment = {
    relateRevision: '682272563ce1a125d546cf79f102530ffff7ea70',
    node: process.version,
    neo4jDriver: require('neo4j-driver/package.json').version,
    os: execFileSync('uname', ['-sr'], { encoding: 'utf8' }).trim(),
    cpus: require('os').cpus().length,
  };
  const all = { queries, timeouts, caps, exit };
  const chosen = process.argv.slice(2);
  for (const name of chosen.length ? chosen : Object.keys(all)) {
    console.log(`== ${name}`);
    await all[name]();
  }
  save();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
