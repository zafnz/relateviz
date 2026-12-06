#!/usr/bin/env node
// Issue #12 checks: local store access modes and the side effects of opening.
//
// Opens disposable stores with the `store-access` harness (the prototype's
// way of opening and serving a store) beside `relate serve`, drives them over
// HTTP and Bolt, and records the files on disk before and after each open.
// Writes evidence/results.json and prints a summary.
//
// Environment:
//   RELATE_MAIN  Relate CLI built from the pinned revision (required)
//   RELATE_150   Relate v1.5.0 CLI, for the older-release store (required)
//   RELATE_SRC   Relate checkout at the pinned revision, for the golden
//                fixtures in testdata/stores (required)
//   HARNESS      store-access binary (default $CARGO_TARGET_DIR/debug/store-access)
//   WORK         scratch directory, wiped first (default ../phase0/phase0-work/issue-12)

'use strict';
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const neo4j = require('neo4j-driver');

const here = path.resolve(__dirname, '..');
const RELATE_MAIN = need('RELATE_MAIN');
const RELATE_150 = need('RELATE_150');
const RELATE_SRC = need('RELATE_SRC');
const HARNESS = process.env.HARNESS || path.join(process.env.CARGO_TARGET_DIR || path.join(here, 'target'), 'debug', 'store-access');
const WORK = path.resolve(process.env.WORK || path.join(here, '..', 'phase0', 'phase0-work', 'issue-12'));
const USER = 'issue12';
const PASSWORD = 'issue12-test-only';
const SERVE_HTTP = 7491;
const SERVE_BOLT = 7692;

function need(name) {
  if (!process.env[name]) { console.error(`${name} is required`); process.exit(2); }
  return process.env[name];
}

const results = { environment: {}, concurrency: [], freshness: [], accessMode: [], openEffects: [] };
const children = new Set();
process.on('exit', () => { for (const c of children) try { c.kill('SIGKILL'); } catch {} });

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- processes ----------

function cli(bin, args, input) {
  const r = spawnSync(bin, args, { input, encoding: 'utf8', timeout: 60000 });
  return { status: r.status, stdout: (r.stdout || '').trim(), stderr: (r.stderr || '').trim() };
}

function openOnce(store, mode) {
  const r = spawnSync(HARNESS, [store, mode, '--no-serve'], { encoding: 'utf8', timeout: 60000 });
  try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return { open: 'error', raw: r.stdout + r.stderr, status: r.status }; }
}

// Start the harness serving `store` in `mode`. Resolves with its ports, or
// with the open error if it refuses.
function harness(store, mode) {
  return new Promise((resolve) => {
    const p = spawn(HARNESS, [store, mode], { stdio: ['pipe', 'pipe', 'pipe'] });
    children.add(p);
    let out = '', err = '', done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    p.stdout.on('data', d => {
      out += d;
      const line = out.split('\n').find(l => l.startsWith('READY ') || l.startsWith('{'));
      if (line && line.startsWith('READY ')) finish({ ...JSON.parse(line.slice(6)), proc: p });
      else if (line) finish({ ...JSON.parse(line), proc: null });
    });
    p.stderr.on('data', d => { err += d; });
    p.on('exit', code => { children.delete(p); finish({ open: 'error', exit: code, stderr: err.trim(), stdout: out.trim(), proc: null }); });
    setTimeout(() => finish({ open: 'timeout', proc: p }), 30000);
  });
}

function stop(h) {
  if (!h || !h.proc) return Promise.resolve();
  return new Promise(r => { h.proc.on('exit', () => r()); h.proc.stdin.end(); setTimeout(() => { try { h.proc.kill('SIGKILL'); } catch {} }, 5000); });
}

// `relate serve` from the pinned CLI. Resolves when HTTP answers, or with its
// stderr if it exits first.
function serve(store, extra = [], bin = RELATE_MAIN) {
  return new Promise((resolve) => {
    const args = ['serve', '--database', store, '--http', String(SERVE_HTTP), '--bolt', String(SERVE_BOLT), '--auth', `${USER}:${PASSWORD}`, ...extra];
    const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(p);
    let err = '', done = false;
    p.stderr.on('data', d => { err += d; });
    p.stdout.on('data', d => { err += d; });
    p.on('exit', code => { children.delete(p); if (!done) { done = true; resolve({ ok: false, exit: code, output: err.trim() }); } });
    const t0 = Date.now();
    (async function poll() {
      while (!done && Date.now() - t0 < 30000) {
        try { await fetch(`http://127.0.0.1:${SERVE_HTTP}/`); done = true; resolve({ ok: true, proc: p, http: SERVE_HTTP, bolt: SERVE_BOLT }); return; } catch {}
        await sleep(100);
      }
      if (!done) { done = true; resolve({ ok: false, output: 'timeout ' + err }); }
    })();
  });
}

function stopServe(s) {
  if (!s || !s.proc) return Promise.resolve();
  return new Promise(r => { s.proc.on('exit', () => r()); s.proc.kill('SIGTERM'); setTimeout(() => { try { s.proc.kill('SIGKILL'); } catch {} }, 10000); });
}

// ---------- queries ----------

const authHeader = 'Basic ' + Buffer.from(`${USER}:${PASSWORD}`).toString('base64');

async function http(port, route, body, method = 'POST') {
  const res = await fetch(`http://127.0.0.1:${port}${route}`, {
    method, headers: { 'content-type': 'application/json', accept: 'application/json', authorization: authHeader },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
}

function summarise(r) {
  if (r.json && r.json.errors && r.json.errors.length) return { status: r.status, error: r.json.errors[0].code + ': ' + r.json.errors[0].message };
  if (r.json && r.json.data) return { status: r.status, values: r.json.data.values };
  return { status: r.status, body: r.json };
}

async function httpAuto(port, statement, extra = {}) {
  return summarise(await http(port, '/db/neo4j/query/v2', { statement, ...extra }));
}

// Begin with accessMode, run the statement, then commit (or roll back on error).
async function httpTx(port, statement, accessMode) {
  const begin = await http(port, '/db/neo4j/query/v2/tx', accessMode ? { accessMode } : {});
  if (begin.status !== 201) return { begin: summarise(begin) };
  const id = begin.json.transaction.id;
  const run = summarise(await http(port, `/db/neo4j/query/v2/tx/${id}`, { statement }));
  let end;
  if (run.error) end = (await http(port, `/db/neo4j/query/v2/tx/${id}`, undefined, 'DELETE')).status;
  else end = summarise(await http(port, `/db/neo4j/query/v2/tx/${id}/commit`, {}));
  return { run, end };
}

function boltDriver(port) {
  return neo4j.driver(`bolt://127.0.0.1:${port}`, neo4j.auth.basic(USER, PASSWORD), { disableLosslessIntegers: true, maxConnectionPoolSize: 4, connectionAcquisitionTimeout: 10000 });
}

function boltErr(e) { return { error: `${e.code}: ${e.message.split('\n')[0]}` }; }

// Auto-commit in a session of the given access mode.
async function boltAuto(port, statement, mode = 'WRITE') {
  const d = boltDriver(port);
  const s = d.session({ defaultAccessMode: mode === 'READ' ? neo4j.session.READ : neo4j.session.WRITE });
  try { const r = await s.run(statement); return { values: r.records.map(x => x.toObject()), protocol: r.summary.server.protocolVersion }; }
  catch (e) { return boltErr(e); }
  finally { await s.close(); await d.close(); }
}

// Unmanaged explicit transaction in a session of the given access mode.
async function boltTx(port, statement, mode = 'WRITE') {
  const d = boltDriver(port);
  const s = d.session({ defaultAccessMode: mode === 'READ' ? neo4j.session.READ : neo4j.session.WRITE });
  const tx = s.beginTransaction();
  try { const r = await tx.run(statement); await tx.commit(); return { values: r.records.map(x => x.toObject()) }; }
  catch (e) { try { await tx.rollback(); } catch {} return boltErr(e); }
  finally { await s.close(); await d.close(); }
}

const COUNT = 'MATCH (n:Probe) RETURN count(n) AS probes';
async function count(port) { const r = await httpAuto(port, COUNT); return r.values ? r.values[0][0] : r; }
async function countBolt(port) { const r = await boltAuto(port, COUNT, 'READ'); return r.values ? r.values[0].probes : r; }

// ---------- files ----------

function snapshot(root) {
  const out = {};
  const base = fs.statSync(root).isDirectory() ? root : path.dirname(root);
  const only = fs.statSync(root).isDirectory() ? null : path.basename(root);
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      const rel = path.relative(base, p);
      if (only && dir === base && !(e.name === only || e.name.startsWith(only + '.') || e.name.startsWith('relate'))) continue;
      if (e.isDirectory()) { out[rel + '/'] = 'dir'; walk(p); }
      else {
        const buf = fs.readFileSync(p);
        const head = buf.subarray(0, 24).toString('latin1').replace(/[^\x20-\x7e]/g, '.');
        out[rel] = `${buf.length}b ${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12)} ${JSON.stringify(head)}`;
      }
    }
  })(base);
  return out;
}

function diff(a, b) {
  const d = { added: {}, removed: {}, changed: {} };
  for (const k of Object.keys(b)) if (!(k in a)) d.added[k] = b[k]; else if (a[k] !== b[k]) d.changed[k] = `${a[k]} -> ${b[k]}`;
  for (const k of Object.keys(a)) if (!(k in b)) d.removed[k] = a[k];
  for (const k of Object.keys(d)) if (!Object.keys(d[k]).length) delete d[k];
  return Object.keys(d).length ? d : 'unchanged';
}

function fresh(name) {
  const p = path.join(WORK, name);
  fs.rmSync(p, { recursive: true, force: true });
  return p;
}

function seed(bin, store) {
  const r = cli(bin, ['query', '--database', store, "CREATE (:Probe {n: 0})"]);
  if (r.status !== 0) throw new Error(`seed ${store}: ${r.stderr}`);
}

function copyFixture(rel, name) {
  const dst = fresh(name);
  fs.cpSync(path.join(RELATE_SRC, 'testdata', 'stores', rel), dst, { recursive: true });
  return dst;
}

// ---------- scenarios ----------

async function concurrency(kind) {
  const store = fresh(kind === 'rl' ? 'concurrency.rl' : 'concurrency-dir');
  seed(RELATE_MAIN, store);
  const rec = { store: kind };

  // 1. relate serve writes; the harness opens read-only beside it.
  const writer = await serve(store);
  rec.writerStarted = writer.ok || writer.output;
  const ro = await harness(store, 'read-only');
  rec.readOnlyBesideWriter = { open: ro.open, error: ro.error, read_only: ro.read_only };
  if (ro.proc) {
    rec.readOnlyBesideWriter.before = await count(ro.http);
    rec.readOnlyBesideWriter.writerCreate = await httpAuto(writer.http, 'CREATE (:Probe {n: 1}) RETURN 1');
    await sleep(500);
    rec.readOnlyBesideWriter.afterWriterCommitHttp = await count(ro.http);
    rec.readOnlyBesideWriter.afterWriterCommitBolt = await countBolt(ro.bolt);
    rec.readOnlyBesideWriter.writeHttp = await httpAuto(ro.http, 'CREATE (:Probe {n: 99})');
    rec.readOnlyBesideWriter.writeBolt = await boltAuto(ro.bolt, 'CREATE (:Probe {n: 99})');
  }
  // 2. A second writable open beside the writer (baseline).
  const rw = await harness(store, 'writable');
  rec.writableBesideWriter = { open: rw.open, error: rw.error };
  await stop(rw);
  await stopServe(writer);

  // 3. The writer starts while the harness still holds the store read-only.
  if (ro.proc) {
    const w2 = await serve(store);
    rec.writerStartsBesideReadOnlyHolder = w2.ok ? 'started' : w2.output;
    if (w2.ok) {
      rec.writerCreateBesideReadOnlyHolder = await httpAuto(w2.http, 'CREATE (:Probe {n: 2}) RETURN 1');
      rec.readOnlyHolderStillSees = await count(ro.http);
    }
    await stopServe(w2);
  }
  await stop(ro);

  // 4. The harness opens writable while `relate serve --read-only` holds it.
  const roServe = await serve(store, ['--read-only']);
  rec.serveReadOnlyStarted = roServe.ok || roServe.output;
  const rw2 = await harness(store, 'writable');
  rec.writableBesideReadOnlyHolder = { open: rw2.open, error: rw2.error };
  if (rw2.proc) {
    rec.writableBesideReadOnlyHolder.create = await httpAuto(rw2.http, 'CREATE (:Probe {n: 3}) RETURN 1');
    if (roServe.ok) rec.writableBesideReadOnlyHolder.readOnlyHolderSees = await count(roServe.http);
  }
  await stop(rw2);
  await stopServe(roServe);

  // 5. Two read-only holders together.
  const a = await harness(store, 'read-only');
  const b = await harness(store, 'read-only');
  rec.twoReadOnlyHolders = { first: a.open, second: b.open, secondError: b.error };
  await stop(a); await stop(b);
  results.concurrency.push(rec);
}

async function freshness(kind, mode) {
  const store = fresh(`${mode}-${kind === 'rl' ? 'store.rl' : 'dir'}`);
  seed(RELATE_MAIN, store);
  const rec = { store: kind, mode };
  const writer = await serve(store);
  const h = await harness(store, mode);
  rec.open = { open: h.open, error: h.error, read_only: h.read_only, open_ms: h.open_ms };
  if (h.proc) {
    rec.before = await count(h.http);
    rec.writerCreate = (await httpAuto(writer.http, 'CREATE (:Probe {n: 1}) RETURN 1')).status;
    const t0 = Date.now();
    let seen = rec.before;
    while (Date.now() - t0 < 3000) { seen = await count(h.http); if (seen !== rec.before) break; await sleep(25); }
    rec.afterWriterCommit = { http: seen, bolt: await countBolt(h.bolt), waitedMs: Date.now() - t0 };
    rec.write = { http: await httpAuto(h.http, 'CREATE (:Probe {n: 99})'), bolt: await boltAuto(h.bolt, 'CREATE (:Probe {n: 99})') };
  }
  await stopServe(writer);
  if (h.proc && mode === 'ephemeral') {
    // Ephemeral holds nothing: the store can be opened writable, even removed, under it.
    const rw = openOnce(store, 'writable');
    rec.writableOpenWhileEphemeralServes = rw.open + (rw.error ? ': ' + rw.error : '');
    fs.rmSync(store, { recursive: true, force: true });
    rec.afterSourceRemoved = await count(h.http);
  }
  if (h.proc && mode === 'follow') {
    // The writer checkpoints at shutdown; a restarted writer adds more.
    const w2 = await serve(store);
    if (w2.ok) {
      await httpAuto(w2.http, 'CREATE (:Probe {n: 4}) RETURN 1');
      await sleep(500);
      rec.afterWriterRestartAndCommit = await count(h.http);
    }
    await stopServe(w2);
  }
  await stop(h);
  results.freshness.push(rec);
}

// A .rl bundle with no writer running: what each non-writable mode holds.
async function bundleWithoutWriter() {
  const out = {};
  for (const mode of ['read-only', 'follow', 'ephemeral']) {
    const store = fresh(`alone-${mode}.rl`);
    seed(RELATE_MAIN, store);
    const h = await harness(store, mode);
    const rec = { open: h.open, error: h.error };
    if (h.proc) {
      const w = await serve(store);
      rec.writerStartsWhileServing = w.ok ? 'started' : w.output.split('\n').slice(-2).join(' ');
      if (w.ok) {
        rec.writerCreate = (await httpAuto(w.http, 'CREATE (:Probe {n: 1}) RETURN 1')).status;
        await sleep(300);
        rec.harnessSees = await count(h.http);
      }
      await stopServe(w);
    }
    await stop(h);
    out[mode] = rec;
  }
  results.bundleWithoutWriter = out;
}

async function accessMode() {
  const store = fresh('access-mode-dir');
  seed(RELATE_MAIN, store);
  const h = await harness(store, 'writable');
  const W = 'CREATE (:Probe {n: 5}) RETURN 1';
  const S = 'CREATE INDEX probe_n IF NOT EXISTS FOR (p:Probe) ON (p.n)';
  const rec = {
    boltReadSessionAutoCommitWrite: await boltAuto(h.bolt, W, 'READ'),
    boltReadSessionTxWrite: await boltTx(h.bolt, W, 'READ'),
    boltReadSessionSchema: await boltAuto(h.bolt, S, 'READ'),
    boltReadSessionRead: await boltAuto(h.bolt, COUNT, 'READ'),
    httpTxReadWrite: await httpTx(h.http, W, 'READ'),
    httpTxReadSchema: await httpTx(h.http, S, 'READ'),
    httpTxReadRead: await httpTx(h.http, COUNT, 'READ'),
    httpAutoCommitReadWrite: await httpAuto(h.http, W, { accessMode: 'READ' }),
    countAfter: await count(h.http),
  };
  await stop(h);
  results.accessMode.push(rec);
}

function effectsOf(label, store, steps) {
  const rec = { case: label, steps: [] };
  let before = snapshot(store);
  rec.initial = before;
  for (const step of steps) {
    let outcome;
    if (step.harness) outcome = openOnce(store, step.harness);
    else outcome = cli(step.cli, step.args(store));
    const after = fs.existsSync(store) ? snapshot(store) : {};
    rec.steps.push({ step: step.label, outcome, change: diff(before, after) });
    before = after;
  }
  results.openEffects.push(rec);
}

const countArgs = s => ['query', '--database', s, '--mode', 'table', 'MATCH (n) RETURN count(n) AS nodes'];
const ro150 = s => ['query', '--read-only', '--database', s, '--mode', 'table', 'MATCH (n) RETURN count(n) AS nodes'];

function openEffects() {
  // A store a current-release user already has: written by the v1.5.0 CLI.
  for (const name of ['v150-dir', 'v150.rl']) {
    const store = fresh(name);
    seed(RELATE_150, store);
    effectsOf(`store written by Relate v1.5.0 (${name.endsWith('.rl') ? '.rl' : 'directory'})`, store, [
      { label: 'read-only open (pinned)', harness: 'read-only' },
      { label: 'writable open (pinned)', harness: 'writable' },
      { label: 'v1.5.0 CLI reads it afterwards', cli: RELATE_150, args: ro150 },
      { label: 'v1.5.0 CLI opens it writable afterwards', cli: RELATE_150, args: countArgs },
    ]);
  }
  // Upstream golden stores: legacy marker spelling, legacy sidecar
  // directory and older WAL magic (Relate ADR-0127, ADR-0623, ADR-0738).
  for (const [rel, name] of [['v0.16.0/parquet', 'golden-v0.16.0-dir'], ['v0.8.0/parquet', 'golden-v0.8.0-dir'], ['v0.16.0/json', 'golden-v0.16.0-json']]) {
    const store = copyFixture(rel, name);
    effectsOf(`upstream golden store ${rel}`, store, [
      { label: 'read-only open (pinned)', harness: 'read-only' },
      { label: 'ephemeral open (pinned)', harness: 'ephemeral' },
      { label: 'writable open (pinned)', harness: 'writable' },
      { label: 'read-only open after adoption (pinned)', harness: 'read-only' },
      { label: 'v1.5.0 CLI reads it afterwards', cli: RELATE_150, args: ro150 },
    ]);
  }
  {
    const dir = fresh('golden-bundle');
    fs.mkdirSync(dir, { recursive: true });
    const store = path.join(dir, 'graph.cl');
    fs.copyFileSync(path.join(RELATE_SRC, 'testdata', 'stores', 'v0.16.0', 'graph.cl'), store);
    effectsOf('upstream golden bundle v0.16.0/graph.cl', store, [
      { label: 'read-only open (pinned)', harness: 'read-only' },
      { label: 'writable open (pinned)', harness: 'writable' },
      { label: 'v1.5.0 CLI reads it afterwards', cli: RELATE_150, args: ro150 },
    ]);
  }
  // relate.yaml beside a .rl bundle (Relate ADR-0719 decision 8).
  {
    const dir = fresh('yaml-beside-bundle');
    fs.mkdirSync(dir, { recursive: true });
    const store = path.join(dir, 'graph.rl');
    seed(RELATE_MAIN, store);
    fs.writeFileSync(path.join(dir, 'relate.yaml'), 'version: 1\npreview:\n  - ontology\n');
    effectsOf('.rl with relate.yaml beside it', store, [
      { label: 'read-only open (pinned)', harness: 'read-only' },
      { label: 'ephemeral open (pinned)', harness: 'ephemeral' },
      { label: 'writable open (pinned)', harness: 'writable' },
    ]);
  }
  // A store the pinned release itself created: does opening change it?
  for (const name of ['current-dir', 'current.rl']) {
    const store = fresh(name);
    seed(RELATE_MAIN, store);
    effectsOf(`store written by the pinned release (${name.endsWith('.rl') ? '.rl' : 'directory'})`, store, [
      { label: 'read-only open (pinned)', harness: 'read-only' },
      { label: 'writable open (pinned)', harness: 'writable' },
    ]);
  }
}

// The preview surface a .rl resolves from a pending relate.yaml beside it,
// before and after a writable open imports it (Relate ADR-0719 decision 8).
async function yamlSurface() {
  const dir = fresh('yaml-surface');
  fs.mkdirSync(dir, { recursive: true });
  const store = path.join(dir, 'graph.rl');
  seed(RELATE_MAIN, store);
  fs.writeFileSync(path.join(dir, 'relate.yaml'), 'version: 1\npreview:\n  - ontology\n');
  const q = "SHOW PROCEDURES YIELD name WHERE name STARTS WITH 'db.ontology' RETURN count(*) AS ontologyProcedures";
  const out = [];
  for (const mode of ['read-only', 'ephemeral', 'writable', 'read-only']) {
    const h = await harness(store, mode);
    out.push({ mode, ontologyProcedures: h.proc ? await httpAuto(h.http, q) : h, files: fs.readdirSync(dir).sort() });
    await stop(h);
  }
  results.yamlImportedSurface = out;
}

// A writer from the current release (v1.5.0 `relate serve`) with the pinned
// release reading beside it.
async function crossVersion() {
  const out = {};
  for (const mode of ['read-only', 'follow', 'writable']) {
    const store = fresh(`cross-${mode}-dir`);
    seed(RELATE_150, store);
    const w = await serve(store, [], RELATE_150);
    const h = await harness(store, mode);
    const rec = { v150WriterStarted: w.ok || w.output, open: h.open, error: h.error };
    if (h.proc && w.ok) {
      rec.before = await count(h.http);
      await httpAuto(w.http, 'CREATE (:Probe {n: 1}) RETURN 1');
      await sleep(500);
      rec.afterV150Commit = await count(h.http);
    }
    await stop(h);
    await stopServe(w);
    rec.manifestAfter = JSON.parse(fs.readFileSync(path.join(store, 'manifest.json'), 'utf8')).format_version;
    out[mode] = rec;
  }
  results.crossVersion = out;
}

(async () => {
  fs.mkdirSync(WORK, { recursive: true });
  results.environment = {
    relateMain: cli(RELATE_MAIN, ['--version']).stdout.split('\n')[0],
    relateMainRevision: spawnSync('git', ['-C', RELATE_SRC, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim(),
    relate150: cli(RELATE_150, ['--version']).stdout.split('\n')[0],
    neo4jDriver: require('neo4j-driver/package.json').version,
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
  };
  const only = process.argv.slice(2);
  const want = s => !only.length || only.includes(s);
  if (want('concurrency')) { await concurrency('dir'); await concurrency('rl'); }
  if (want('freshness')) await bundleWithoutWriter();
  if (want('freshness')) for (const kind of ['dir', 'rl']) for (const mode of ['read-only', 'follow', 'ephemeral']) await freshness(kind, mode);
  if (want('access-mode')) await accessMode();
  if (want('open-effects')) { openEffects(); await yamlSurface(); }
  if (want('cross-version')) await crossVersion();
  const file = path.join(here, 'evidence', only.length ? `results-${only.join('-')}.json` : 'results.json');
  // Paths are written relative to the scratch directory.
  fs.writeFileSync(file, JSON.stringify(results, null, 2).split(WORK).join('<work>') + '\n');
  console.log(JSON.stringify(results, null, 1));
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
