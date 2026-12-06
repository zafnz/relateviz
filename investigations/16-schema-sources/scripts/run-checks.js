#!/usr/bin/env node
// Issue #16 checks: ontology availability, discovery sources, virtual entity
// identity, system_ontologies and Markdown vault stores, on HTTP and Bolt,
// against `relate serve` (direct) and the embedded host in src/main.rs.
//
// Usage: node scripts/run-checks.js WORKDIR
// WORKDIR is a scratch directory; every store is created there and is
// disposable. RELATE names the Relate CLI built from the pinned revision.
// Writes evidence/results.json.

'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const neo4j = require('neo4j-driver');

const here = path.resolve(__dirname, '..');
const phase0 = path.resolve(here, '../phase0');
const work = path.resolve(process.argv[2] || fail('usage: run-checks.js WORKDIR'));
const RELATE = process.env.RELATE || '/home/vscode/src/bin/relate-main';
const HOST = path.join(process.env.CARGO_TARGET_DIR || path.join(here, 'target'), 'debug/schema-sources');
const USER = 'relateviz';
const PASS = 'phase0-test-only';
const HTTP_PORT = 17474;
const BOLT_PORT = 17687;
const FIXTURE = fs.readFileSync(path.join(phase0, 'fixtures/graph.cypher'), 'utf8');
const ONTOLOGY = fs.readFileSync(path.join(phase0, 'fixtures/ontology.json'), 'utf8');

function fail(msg) { console.error(msg); process.exit(2); }

// ------------------------------------------------------------------ stores

function cli(args, { input, env } = {}) {
  const r = spawnSync(RELATE, args, { input, env: { ...cleanEnv(), ...env }, encoding: 'utf8', timeout: 120000 });
  return { status: r.status, stdout: r.stdout.trim(), stderr: r.stderr.trim() };
}

function cleanEnv() {
  const env = { ...process.env };
  delete env.RELATE_PREVIEW;
  delete env.RELATE_AUTH;
  delete env.RELATE_SNAPSHOT_FORMAT;
  return env;
}

function makeStore(name, cypher = FIXTURE) {
  const store = path.join(work, name);
  fs.rmSync(store, { recursive: true, force: true });
  const r = cli(['query', '--database', store], { input: cypher });
  if (r.status !== 0) fail(`cannot create ${name}: ${r.stderr}`);
  return store;
}

function listTree(dir) {
  const out = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { out.push(`${p}/`); walk(path.join(d, e.name), p); } else out.push(p);
    }
  };
  walk(dir, '');
  return out;
}

// ------------------------------------------------------------------ servers

async function start(kind, store, { env = {}, preview, markdown, readOnly } = {}) {
  let cmd, args;
  if (kind === 'direct') {
    cmd = RELATE;
    args = ['serve', '--database', store, '--http', String(HTTP_PORT), '--bolt', String(BOLT_PORT), '--auth', `${USER}:${PASS}`];
    if (preview) args.push('--preview', preview);
    if (markdown) args.push('--snapshot-format', 'markdown');
    if (readOnly) args.push('--read-only');
  } else {
    cmd = HOST;
    args = ['--store', store, '--http', String(HTTP_PORT), '--bolt', String(BOLT_PORT)];
    if (preview) args.push('--preview', preview);
    if (markdown) args.push('--markdown');
    if (readOnly) args.push('--read-only');
  }
  const proc = spawn(cmd, args, { env: { ...cleanEnv(), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  proc.stdout.on('data', (d) => { output += d; });
  proc.stderr.on('data', (d) => { output += d; });
  const exited = new Promise((resolve) => proc.on('exit', (code) => resolve(code)));
  const deadline = Date.now() + 30000;
  for (;;) {
    const code = await Promise.race([exited, sleep(100).then(() => undefined)]);
    if (code !== undefined) return { error: output.trim(), stop: async () => {} };
    if (await reachable()) break;
    if (Date.now() > deadline) { proc.kill('SIGKILL'); fail(`${kind} server did not start: ${output}`); }
  }
  return {
    output: () => output,
    stop: async () => {
      proc.kill('SIGTERM');
      const t = setTimeout(() => proc.kill('SIGKILL'), 10000);
      await exited;
      clearTimeout(t);
    },
  };
}

async function reachable() {
  try {
    await fetch(`http://127.0.0.1:${HTTP_PORT}/`, { signal: AbortSignal.timeout(1000) });
    return true;
  } catch { return false; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ clients

// HTTP Query API with typed JSON, as the Phase 0 page uses it.
async function http(statement, parameters = {}, database = 'neo4j') {
  const res = await fetch(`http://127.0.0.1:${HTTP_PORT}/db/${encodeURIComponent(database)}/query/v2`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/vnd.neo4j.query',
      Accept: 'application/vnd.neo4j.query',
      Authorization: 'Basic ' + Buffer.from(`${USER}:${PASS}`).toString('base64'),
    },
    body: JSON.stringify({ statement, parameters: typedParams(parameters) }),
    signal: AbortSignal.timeout(60000),
  });
  const body = await res.json().catch(() => ({}));
  if (body.errors && body.errors.length) {
    return { error: { status: res.status, code: body.errors[0].code, message: body.errors[0].message } };
  }
  const fields = body.data.fields;
  return { rows: body.data.values.map((row) => Object.fromEntries(fields.map((f, i) => [f, fromTyped(row[i])]))) };
}

function typedParams(params) {
  const out = {};
  for (const [k, v] of Object.entries(params)) {
    if (typeof v === 'string') out[k] = { $type: 'String', _value: v };
    else if (Number.isInteger(v)) out[k] = { $type: 'Integer', _value: String(v) };
    else if (Array.isArray(v)) out[k] = { $type: 'List', _value: v.map((x) => typedParams({ x }).x) };
    else throw new Error(`unsupported parameter ${k}`);
  }
  return out;
}

function fromTyped(v) {
  if (v === null || typeof v !== 'object') return v;
  const t = v.$type;
  const x = v._value;
  switch (t) {
    case 'Null': return null;
    case 'Boolean': case 'String': return x;
    case 'Integer': return Number(x);
    case 'Float': return Number(x);
    case 'List': return x.map(fromTyped);
    case 'Map': return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, fromTyped(y)]));
    case 'Node':
      return { kind: 'node', elementId: x._element_id, labels: x._labels, properties: fromTyped({ $type: 'Map', _value: x._properties }) };
    case 'Relationship':
      return {
        kind: 'relationship', elementId: x._element_id, type: x._type,
        start: x._start_node_element_id, end: x._end_node_element_id,
        properties: fromTyped({ $type: 'Map', _value: x._properties }),
      };
    default: return { $type: t, _value: x };
  }
}

let driver;
async function bolt(statement, parameters = {}, database = 'neo4j') {
  const session = driver.session({ database });
  try {
    const result = await session.run(statement, parameters);
    return { rows: result.records.map((r) => Object.fromEntries(r.keys.map((k) => [k, fromBolt(r.get(k))]))) };
  } catch (e) {
    return { error: { code: e.code, message: e.message } };
  } finally {
    await session.close();
  }
}

function fromBolt(v) {
  if (v === null || v === undefined) return null;
  if (neo4j.isInt(v)) return v.toNumber();
  if (Array.isArray(v)) return v.map(fromBolt);
  if (v instanceof neo4j.types.Node) {
    return { kind: 'node', elementId: v.elementId, identity: v.identity.toNumber(), labels: v.labels, properties: fromBolt(v.properties) };
  }
  if (v instanceof neo4j.types.Relationship) {
    return {
      kind: 'relationship', elementId: v.elementId, identity: v.identity.toNumber(), type: v.type,
      start: v.startNodeElementId, end: v.endNodeElementId, properties: fromBolt(v.properties),
    };
  }
  if (typeof v === 'object' && v.constructor === Object) return Object.fromEntries(Object.entries(v).map(([k, y]) => [k, fromBolt(y)]));
  return v;
}

async function withServer(kind, store, opts, fn) {
  const server = await start(kind, store, opts);
  if (server.error !== undefined) return { startError: server.error };
  driver = neo4j.driver(`bolt://127.0.0.1:${BOLT_PORT}`, neo4j.auth.basic(USER, PASS), { disableLosslessIntegers: false });
  try {
    const out = {};
    for (const [name, q] of [['http', http], ['bolt', bolt]]) out[name] = await fn(q, name);
    out.boltProtocol = (await driver.getServerInfo()).protocolVersion;
    return out;
  } finally {
    await driver.close();
    await server.stop();
  }
}

// Strip what legitimately differs between transports before comparing.
function comparable(x) {
  return JSON.parse(JSON.stringify(x, (k, v) => (k === 'identity' ? undefined : v)));
}

// ------------------------------------------------------------------ checks

async function availability(q) {
  const caps = await q('CALL dbms.listCapabilities() YIELD name, value RETURN name, value ORDER BY name');
  const procs = await q("SHOW PROCEDURES YIELD name WHERE name STARTS WITH 'db.ontology' RETURN name ORDER BY name");
  const get = await q("CALL db.ontology.get('json') YIELD ontology RETURN ontology IS NULL AS absent");
  const dbs = await q('SHOW DATABASES YIELD name RETURN name ORDER BY name');
  const useSys = await q('USE system_ontologies RETURN 1 AS one');
  const sysDirect = await q('RETURN 1 AS one', {}, 'system_ontologies');
  const sysMatch = await q('MATCH (n) RETURN count(n) AS n', {}, 'system_ontologies');
  const labels = await q('CALL db.labels() YIELD label RETURN collect(label) AS labels');
  return {
    capabilityRows: caps.error || caps.rows,
    ontologyProcedures: procs.error || procs.rows.map((r) => r.name),
    ontologyGet: get.error || get.rows[0],
    showDatabases: dbs.error || dbs.rows.map((r) => r.name),
    useSystemOntologies: useSys.error || useSys.rows,
    sessionOnSystemOntologies: sysDirect.error || sysDirect.rows,
    matchOnSystemOntologies: sysMatch.error || sysMatch.rows,
    discoveryUnaffected: labels.error || labels.rows[0].labels,
  };
}

async function checkAvailability() {
  const plain = makeStore('avail-plain');
  const yaml = makeStore('avail-yaml');
  fs.writeFileSync(path.join(yaml, 'relate.yaml'), 'version: 1\npreview:\n  - ontology\n');
  const cases = [
    ['off', plain, {}],
    ['environment RELATE_PREVIEW=ontology', plain, { env: { RELATE_PREVIEW: 'ontology' } }],
    ["store's relate.yaml preview list", yaml, {}],
    ['program option (serve --preview / OpenOptions::preview)', plain, { preview: 'ontology' }],
  ];
  const out = {};
  for (const [name, store, opts] of cases) {
    out[name] = {};
    for (const kind of ['direct', 'embedded']) out[name][kind] = await withServer(kind, store, opts, availability);
  }
  return out;
}

const DISCOVERY = {
  D01: 'CALL db.labels() YIELD label RETURN label ORDER BY label',
  D02: 'CALL db.relationshipTypes() YIELD relationshipType RETURN relationshipType ORDER BY relationshipType',
  D03: 'CALL db.propertyKeys() YIELD propertyKey RETURN propertyKey ORDER BY propertyKey',
  D04: 'CALL db.schema.nodeTypeProperties() YIELD nodeType, nodeLabels, propertyName, propertyTypes, mandatory RETURN nodeType, nodeLabels, propertyName, propertyTypes, mandatory ORDER BY nodeType, propertyName',
  D05: 'CALL db.schema.relTypeProperties() YIELD relType, propertyName, propertyTypes, mandatory RETURN relType, propertyName, propertyTypes, mandatory ORDER BY relType, propertyName',
  D06: 'CALL db.schema.visualization(false) YIELD nodes, relationships RETURN nodes, relationships',
  D06_default: 'CALL db.schema.visualization() YIELD nodes, relationships RETURN nodes, relationships',
  D07: 'SHOW CURRENT GRAPH TYPE',
  D08: 'SHOW CURRENT GRAPH TYPE AS GRAPH',
  D09: 'SHOW INDEXES YIELD name, type, entityType, labelsOrTypes, properties, owningConstraint RETURN name, type, entityType, labelsOrTypes, properties, owningConstraint ORDER BY name',
  D10: 'SHOW CONSTRAINTS YIELD name, type, entityType, labelsOrTypes, properties RETURN name, type, entityType, labelsOrTypes, properties ORDER BY name',
  D11: "CALL db.ontology.get('json') YIELD ontology RETURN ontology",
  D12: 'MATCH (n) RETURN labels(n) AS labels, count(*) AS count ORDER BY count DESC, labels',
  D13: 'MATCH (a)-[r]->(b) RETURN labels(a) AS source, type(r) AS relationship, labels(b) AS target, count(*) AS count ORDER BY source, relationship, target',
};

async function discovery(q) {
  const out = {};
  for (const [id, stmt] of Object.entries(DISCOVERY)) {
    const r = await q(stmt);
    out[id] = r.error || sortViz(r.rows);
  }
  return out;
}

function sortViz(rows) {
  for (const row of rows) {
    for (const k of ['nodes', 'relationships']) {
      if (Array.isArray(row[k])) row[k].sort((a, b) => JSON.stringify(comparable(a)).localeCompare(JSON.stringify(comparable(b))));
    }
  }
  return rows;
}

// Schema-only additions: a label and a property key that exist only in an
// index or constraint, a relationship index, and a relationship type,
// label and key whose data was deleted. KNOWS has two observed label
// combinations whose cross product adds two that are not in the data.
const EXTRA = `
CREATE (:Person)-[:KNOWS]->(:Person), (:Robot)-[:KNOWS]->(:Dog);
CREATE INDEX probe_schema_only_label FOR (n:SchemaOnly) ON (n.schemaOnlyKey);
CREATE INDEX probe_rel_weight FOR ()-[r:CONNECTS_TO]-() ON (r.weight);
CREATE CONSTRAINT probe_location_key FOR (n:Location) REQUIRE n.key IS NOT NULL;
CREATE (:Deleted {deletedKey: 1})-[:DELETED_TYPE]->(:Deleted);
MATCH (n:Deleted) DETACH DELETE n;
`;

async function checkDiscovery() {
  const base = makeStore('discovery');
  const extra = makeStore('discovery-extra', FIXTURE + EXTRA);
  const ontology = makeStore('discovery-ontology');
  const opts = { env: { RELATE_PREVIEW: 'ontology' } };
  // Store the ontology document without applying it.
  await withServer('embedded', ontology, opts, async (q, name) => (name === 'http' ? q('CALL db.ontology.set($d)', { d: ONTOLOGY }) : null));
  const out = {};
  for (const [name, store] of [['baseline', base], ['schema-only and deleted tokens', extra], ['stored ontology, not applied', ontology]]) {
    const runs = {};
    for (const kind of ['direct', 'embedded']) runs[kind] = await withServer(kind, store, opts, discovery);
    const ref = JSON.stringify(comparable(runs.embedded.http));
    out[name] = {
      results: runs.embedded.http,
      boltIdentities: runs.embedded.bolt.D06,
      sameOnEveryPath: ['direct', 'embedded'].every((k) => ['http', 'bolt'].every((t) => JSON.stringify(comparable(runs[k][t])) === ref)),
      differences: ['direct', 'embedded'].flatMap((k) => ['http', 'bolt'].flatMap((t) =>
        Object.keys(DISCOVERY).filter((id) => JSON.stringify(comparable(runs[k][t][id])) !== JSON.stringify(comparable(runs.embedded.http[id]))).map((id) => `${k}/${t}/${id}`))),
    };
  }
  return out;
}

async function identity(q, transport) {
  const out = {};
  const viz = await q('CALL db.schema.visualization(false) YIELD nodes, relationships RETURN nodes, relationships');
  const vnodes = viz.rows[0].nodes;
  const vrels = viz.rows[0].relationships;
  out.virtualNodeIds = vnodes.map((n) => ({ name: n.properties.name, elementId: n.elementId, identity: n.identity }));
  out.virtualRelationshipIds = vrels.map((r) => ({ name: r.properties.name, elementId: r.elementId, identity: r.identity, start: r.start, end: r.end }));
  const numeric = await q('CALL db.schema.visualization(false) YIELD nodes UNWIND nodes AS n RETURN n.name AS name, id(n) AS id, elementId(n) AS elementId ORDER BY name');
  out.virtualIdFunctions = numeric.error || numeric.rows;
  const gt = await q('SHOW CURRENT GRAPH TYPE AS GRAPH');
  out.graphTypeAsGraph = gt.error || gt.rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Array.isArray(v) ? v.map((e) => ({ elementId: e.elementId, identity: e.identity, labels: e.labels, type: e.type })) : v])));
  const ids = vnodes.map((n) => n.elementId);
  const byElement = await q('MATCH (n) WHERE elementId(n) IN $ids RETURN count(n) AS found', { ids });
  out.lookupVirtualNodesByElementId = byElement.error || byElement.rows[0];
  const relIds = vrels.map((r) => r.elementId);
  const relLookup = await q('MATCH ()-[r]->() WHERE elementId(r) IN $ids RETURN count(r) AS found', { ids: relIds });
  out.lookupVirtualRelationshipsByElementId = relLookup.error || relLookup.rows[0];
  const stored = await q("MATCH (n) WHERE n.key IN ['a', 'f'] RETURN n.key AS key, id(n) AS id, elementId(n) AS elementId ORDER BY key");
  out.storedNodeIds = stored.rows;
  const storedRel = await q('MATCH ()-[r]->() RETURN id(r) AS id, elementId(r) AS elementId ORDER BY id LIMIT 2');
  out.storedRelationshipIds = storedRel.rows;
  if (transport === 'http') {
    // The issue asks to confirm the documented silent no-op. This store is a
    // disposable copy; counts and properties are compared before and after.
    const before = await q('MATCH (n) WITH count(n) AS nodes MATCH ()-[r]->() RETURN nodes, count(r) AS relationships');
    const probes = {
      'SET property on virtual node': 'CALL db.schema.visualization(false) YIELD nodes UNWIND nodes AS n SET n.probe = 1 RETURN count(*) AS rows, collect(n.probe) AS probeAfterSet',
      'SET label on virtual node': 'CALL db.schema.visualization(false) YIELD nodes UNWIND nodes AS n SET n:Probe RETURN count(*) AS rows, collect(labels(n)) AS labelsAfterSet',
      'REMOVE property on virtual node': 'CALL db.schema.visualization(false) YIELD nodes UNWIND nodes AS n REMOVE n.name RETURN count(*) AS rows, collect(n.name) AS nameAfterRemove',
      'SET property on virtual relationship': 'CALL db.schema.visualization(false) YIELD relationships UNWIND relationships AS r SET r.probe = 1 RETURN count(*) AS rows, collect(r.probe) AS probeAfterSet',
      'DELETE virtual relationship': 'CALL db.schema.visualization(false) YIELD relationships UNWIND relationships AS r DELETE r RETURN count(*) AS rows',
      'DETACH DELETE virtual node': 'CALL db.schema.visualization(false) YIELD nodes UNWIND nodes AS n DETACH DELETE n RETURN count(*) AS rows',
      'DELETE virtual node': 'CALL db.schema.visualization(false) YIELD nodes UNWIND nodes AS n DELETE n RETURN count(*) AS rows',
      'SET on graph type entity': 'SHOW CURRENT GRAPH TYPE AS GRAPH YIELD nodes UNWIND nodes AS n SET n.probe = 1 RETURN count(*) AS rows',
    };
    out.mutationProbes = {};
    for (const [name, stmt] of Object.entries(probes)) {
      const r = await q(stmt);
      out.mutationProbes[name] = r.error || r.rows[0];
    }
    const after = await q('MATCH (n) WITH count(n) AS nodes MATCH ()-[r]->() RETURN nodes, count(r) AS relationships');
    const residue = await q('MATCH (n) WHERE n.probe IS NOT NULL OR n:Probe RETURN count(n) AS n');
    const vizAfter = await q('CALL db.schema.visualization(false) YIELD nodes RETURN [n IN nodes | n.name] AS names');
    out.countsBefore = before.rows[0];
    out.countsAfter = after.rows[0];
    out.probeResidue = residue.rows[0];
    out.visualizationAfterProbes = vizAfter.rows[0];
  }
  return out;
}

async function checkIdentity() {
  const out = {};
  const store = makeStore('identity');
  for (const kind of ['direct', 'embedded']) out[kind] = await withServer(kind, store, {}, identity);
  // ADR-0698 (proposed) would spell the entity segment as length-prefixed
  // decimal: id 7 as `na7`. Check which spelling resolves now.
  const ids = makeStore('ids', 'UNWIND range(0, 11) AS i CREATE (:N {i: i})');
  out.elementIdSpelling = await withServer('embedded', ids, {}, async (q) => {
    const r = await q('MATCH (n:N) WHERE n.i IN [0, 7, 10] RETURN n.i AS i, id(n) AS id, elementId(n) AS elementId ORDER BY i');
    const plain = await q("MATCH (n) WHERE elementId(n) = '4:rl-id:n7' RETURN n.i AS i");
    const sortable = await q("MATCH (n) WHERE elementId(n) = '4:rl-id:na7' RETURN n.i AS i");
    return { ids: r.rows, plainForm: plain.error || plain.rows, lengthPrefixedForm: sortable.error || sortable.rows };
  });
  // Numeric ids are not reused: after a delete, and after a reopen.
  const reuse = makeStore('reuse', 'CREATE (:R {k: 1}), (:R {k: 2})');
  const step1 = cli(['query', '--database', reuse, '--mode', 'table', "MATCH (n:R {k: 2}) WITH n, id(n) AS id DELETE n RETURN id"]);
  const step2 = cli(['query', '--database', reuse, '--mode', 'table', "CREATE (n:R {k: 3}) RETURN id(n) AS id, elementId(n) AS elementId"]);
  out.idReuse = { deleted: step1.stdout || step1.stderr, createdAfterReopen: step2.stdout || step2.stderr };
  return out;
}

// ------------------------------------------------------------------ vaults

const VAULT_ONTOLOGY = {
  schema: 'https://neo4j.com/docs/ontology-graph-spec/1.1.0/schema.json',
  id: 'vault',
  version: '1',
  nodes: {
    book: { label: 'Book', properties: { title: { type: 'STRING', key: true } } },
    author: { label: 'Author', properties: { name: { type: 'STRING', key: true } } },
  },
  relationships: {
    written_by: { type: 'WRITTEN_BY', from: { node: 'book' }, to: { node: 'author' } },
  },
};

function writeNotes(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'Book'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'Author'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Book/Dune.md'), '---\ntype: Book\ntitle: Dune\nyear: 1965\nWRITTEN_BY:\n  - "[[Author/Frank Herbert]]"\n---\nA desert novel.\n');
  fs.writeFileSync(path.join(dir, 'Author/Frank Herbert.md'), '---\ntype: Author\nname: Frank Herbert\n---\n');
}

function checkpointWithCli(dir) {
  const r = cli(['query', '--database', dir, '--mode', 'table', 'MATCH (n) RETURN labels(n) AS labels, properties(n) AS properties']);
  return { status: r.status, stdout: r.stdout, error: r.stderr.split('\n').filter((l) => l.startsWith('Error')).join('\n'), filesAfter: listTree(dir).filter((f) => !f.startsWith('.relate/')) };
}

async function vaultDiscovery(q) {
  const out = {};
  for (const id of ['D01', 'D02', 'D06', 'D07', 'D09', 'D10', 'D11', 'D12', 'D13']) {
    const r = await q(DISCOVERY[id]);
    out[id] = r.error || sortViz(r.rows);
  }
  const write = await q("CREATE (b:Book {title: 'Children of Dune', pages: 444}) RETURN b.title AS title");
  out.writeOutsideGeneratedType = write.error || write.rows;
  const off = await q('CREATE (:Book) RETURN 1 AS ok');
  out.writeWithoutKey = off.error || off.rows;
  const set = await q('CALL db.ontology.set($d)', { d: JSON.stringify(VAULT_ONTOLOGY) });
  out.ontologySet = set.error || set.rows;
  const drop = await q('CALL db.ontology.drop()');
  out.ontologyDrop = drop.error || drop.rows;
  return out;
}

async function checkVaults() {
  const out = {};
  // A folder of notes that has never been opened by Relate.
  const fresh = path.join(work, 'vault-fresh');
  writeNotes(fresh);
  const before = listTree(fresh);
  const plainOpen = await start('embedded', fresh, {});
  out.firstOpenWithoutCodec = plainOpen.error !== undefined ? { refused: plainOpen.error } : { opened: true };
  if (plainOpen.error === undefined) await plainOpen.stop();
  const readOnlyOpen = await start('embedded', fresh, { markdown: true, readOnly: true });
  out.firstOpenReadOnly = readOnlyOpen.error !== undefined ? { refused: readOnlyOpen.error } : { opened: true, filesAfter: listTree(fresh) };
  if (readOnlyOpen.error === undefined) await readOnlyOpen.stop();
  out.firstOpenWritable = await withServer('embedded', fresh, { markdown: true, env: { RELATE_PREVIEW: 'ontology' } }, vaultDiscovery);
  out.filesBefore = before;
  out.filesAfterWritableSession = listTree(fresh);
  // The embedded host exits without a checkpoint; the next opener that
  // checkpoints (here the CLI) writes the notes.
  out.nextCliOpen = checkpointWithCli(fresh);
  // Reopen without the codec option: the manifest now identifies the store.
  const reopen = await start('embedded', fresh, {});
  out.reopenWithoutCodec = reopen.error !== undefined ? { refused: reopen.error } : { opened: true };
  if (reopen.error === undefined) await reopen.stop();

  // A vault with a committed ontology file at its root (ADR-0649).
  const committed = path.join(work, 'vault-committed');
  writeNotes(committed);
  fs.writeFileSync(path.join(committed, 'ontology.json'), JSON.stringify(VAULT_ONTOLOGY, null, 2));
  out.committedOntology = await withServer('embedded', committed, { markdown: true, env: { RELATE_PREVIEW: 'ontology' } }, async (q) => {
    const r = await vaultDiscovery(q);
    const get = await q("CALL db.ontology.get('json') YIELD ontology RETURN ontology IS NULL AS absent");
    r.ontologyGetAfter = get.error || get.rows;
    return r;
  });
  out.committedOntologyNextCliOpen = checkpointWithCli(committed);
  out.committedOntologyFileUnchanged = fs.readFileSync(path.join(committed, 'ontology.json'), 'utf8') === JSON.stringify(VAULT_ONTOLOGY, null, 2);
  return out;
}

// ------------------------------------------------------------------ main

async function main() {
  fs.mkdirSync(work, { recursive: true });
  const results = {
    relate: cli(['--version']).stdout.split('\n')[0],
    revision: '682272563ce1a125d546cf79f102530ffff7ea70',
    driver: require('neo4j-driver/package.json').version,
    ran: new Date().toISOString(),
  };
  const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
  for (const [name, fn] of [['availability', checkAvailability], ['discovery', checkDiscovery], ['identity', checkIdentity], ['vaults', checkVaults]]) {
    if (only && !only.includes(name)) continue;
    console.log(`running ${name}`);
    results[name] = await fn();
  }
  const file = path.join(here, 'evidence', only ? `results-${only.join('-')}.json` : 'results.json');
  fs.writeFileSync(file, JSON.stringify(results, null, 2).split(work).join('WORKDIR') + '\n');
  console.log(`wrote ${path.relative(process.cwd(), file)}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
