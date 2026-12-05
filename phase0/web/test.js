// Phase 0 browser test page. Disposable: transport adapters and checks for
// PHASE0.md experiments, not production application code.
'use strict';

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Shared value representation (T03). Both adapters convert results to this:
//   null, boolean, string        as JavaScript values
//   Integer                      BigInt (never Number: values above 2^53 must survive)
//   Float                        Number
//   List, Map                    Array, plain object
//   Node          { $type: 'Node', id, labels, properties }
//   Relationship  { $type: 'Relationship', id, type, start, end, properties }
//   Path          { $type: 'Path', nodes, relationships }
//   Duration      { $type: 'Duration', months, days, seconds, nanoseconds } (BigInt)
//   Point         { $type: 'Point', srid, x, y, z? }
//   Bytes         { $type: 'Bytes', base64 }
//   other types   { $type, value } with the server's string form (temporal types)
// `id` is the database's element ID string. It is only meaningful for the
// current database and connection.

/** Temporal text with trailing zeros of fractional seconds removed. */
const temporal = (type, text) => ({ $type: type, value: text.replace(/\.(\d*?)0+(?=$|[^\d])/, (_, d) => (d ? `.${d}` : '')) });

const mapValues = (object, fn) => Object.fromEntries(Object.entries(object).map(([k, v]) => [k, fn(v)]));

function parseIsoDuration(text) {
  const m = /^(-)?P(?:(-?\d+)Y)?(?:(-?\d+)M)?(?:(-?\d+)W)?(?:(-?\d+)D)?(?:T(?:(-?\d+)H)?(?:(-?\d+)M)?(?:(-?\d+)(?:\.(\d{1,9}))?S)?)?$/.exec(text);
  if (!m) return { $type: 'Duration', unparsed: text };
  const n = (s) => BigInt(s || 0);
  const sign = m[1] ? -1n : 1n;
  const nanos = BigInt((m[9] || '').padEnd(9, '0') || 0);
  return {
    $type: 'Duration',
    months: sign * (n(m[2]) * 12n + n(m[3])),
    days: sign * (n(m[4]) * 7n + n(m[5])),
    seconds: sign * (n(m[6]) * 3600n + n(m[7]) * 60n + n(m[8])),
    nanoseconds: sign * (m[8] && m[8].startsWith('-') ? -nanos : nanos),
  };
}

function parseWktPoint(text) {
  const m = /^SRID=(\d+);POINT(?: Z)? \(([^)]*)\)$/.exec(text);
  if (!m) return { $type: 'Point', unparsed: text };
  const [x, y, z] = m[2].trim().split(/\s+/).map(Number);
  return z === undefined ? { $type: 'Point', srid: Number(m[1]), x, y } : { $type: 'Point', srid: Number(m[1]), x, y, z };
}

/** Convert one Query API typed value to the shared representation. */
function fromHttp(value) {
  const { $type: type, _value: v } = value;
  switch (type) {
    case 'Null': return null;
    case 'Boolean': case 'String': return v;
    case 'Integer': return BigInt(v);
    case 'Float': return Number(v);
    case 'List': return v.map(fromHttp);
    case 'Map': return mapValues(v, fromHttp);
    case 'Node': return { $type: 'Node', id: v._element_id, labels: v._labels, properties: mapValues(v._properties, fromHttp) };
    case 'Relationship': return {
      $type: 'Relationship', id: v._element_id, type: v._type,
      start: v._start_node_element_id, end: v._end_node_element_id, properties: mapValues(v._properties, fromHttp),
    };
    case 'Path': {
      const parts = v.map(fromHttp);
      return { $type: 'Path', nodes: parts.filter((_, i) => i % 2 === 0), relationships: parts.filter((_, i) => i % 2 === 1) };
    }
    case 'Duration': return parseIsoDuration(v);
    case 'Point': return parseWktPoint(v);
    case 'Base64': return { $type: 'Bytes', base64: v };
    default: return temporal(type, v);
  }
}

const big = (i) => BigInt(i.toString());

/** Convert one neo4j-driver value to the shared representation. */
function fromBolt(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean' || typeof v === 'string' || typeof v === 'number') return v;
  if (typeof v === 'bigint' || neo4j.isInt(v)) return BigInt(v.toString());
  if (Array.isArray(v)) return v.map(fromBolt);
  if (v instanceof Uint8Array) return { $type: 'Bytes', base64: btoa(String.fromCharCode(...v)) };
  if (neo4j.isNode(v)) return { $type: 'Node', id: v.elementId, labels: v.labels, properties: mapValues(v.properties, fromBolt) };
  if (neo4j.isRelationship(v)) return {
    $type: 'Relationship', id: v.elementId, type: v.type,
    start: v.startNodeElementId, end: v.endNodeElementId, properties: mapValues(v.properties, fromBolt),
  };
  if (neo4j.isPath(v)) return {
    $type: 'Path',
    nodes: [v.start, ...v.segments.map((s) => s.end)].map(fromBolt),
    relationships: v.segments.map((s) => fromBolt(s.relationship)),
  };
  if (neo4j.isDuration(v)) return {
    $type: 'Duration', months: big(v.months), days: big(v.days), seconds: big(v.seconds), nanoseconds: big(v.nanoseconds),
  };
  if (neo4j.isPoint(v)) {
    const p = { $type: 'Point', srid: Number(v.srid), x: v.x, y: v.y };
    if (v.z !== undefined) p.z = v.z;
    return p;
  }
  if (neo4j.isDate(v)) return temporal('Date', v.toString());
  if (neo4j.isLocalTime(v)) return temporal('LocalTime', v.toString());
  if (neo4j.isTime(v)) return temporal('Time', v.toString());
  if (neo4j.isLocalDateTime(v)) return temporal('LocalDateTime', v.toString());
  if (neo4j.isDateTime(v)) return temporal(v.timeZoneId ? 'ZonedDateTime' : 'OffsetDateTime', v.toString());
  return mapValues(v, fromBolt);
}

/** JSON text for display and comparison; BigInt is written as "<digits>n". */
function stringify(value, space) {
  return JSON.stringify(value, (k, v) => (typeof v === 'bigint' ? `${v}n` : v), space);
}

// ---------------------------------------------------------------------------
// Transport adapters. run(statement, params) resolves to
// { fields, rows, counters, raw } with rows in the shared representation and
// raw in the transport's own form, or rejects with a DatabaseError.

/** Encode a JavaScript value as a Query API typed parameter envelope. */
function toTyped(value) {
  if (value === null || value === undefined) return { $type: 'Null', _value: null };
  if (typeof value === 'bigint') return { $type: 'Integer', _value: value.toString() };
  // Same rule as the shared representation and the Bolt driver: Number is
  // Float, BigInt is Integer.
  if (typeof value === 'number') return { $type: 'Float', _value: String(value) };
  if (typeof value === 'boolean') return { $type: 'Boolean', _value: value };
  if (typeof value === 'string') return { $type: 'String', _value: value };
  if (Array.isArray(value)) return { $type: 'List', _value: value.map(toTyped) };
  return { $type: 'Map', _value: mapValues(value, toTyped) };
}

/**
 * A failure presented to the UI. `kind` is 'database' when the server
 * answered with an error and 'transport' when no database answer arrived.
 */
class DatabaseError extends Error {
  constructor(kind, message, details) {
    super(message);
    this.kind = kind;
    this.details = details;
  }
}

function httpAdapter({ url, user, password, database = 'neo4j' }) {
  const base = url.replace(/\/+$/, '');
  const authorization = 'Basic ' + btoa(`${user}:${password}`);
  return {
    name: 'http',
    async run(statement, params = {}) {
      let response;
      try {
        response = await fetch(`${base}/db/${encodeURIComponent(database)}/query/v2`, {
          method: 'POST',
          headers: {
            Authorization: authorization,
            'Content-Type': 'application/vnd.neo4j.query',
            Accept: 'application/vnd.neo4j.query',
          },
          body: JSON.stringify({ statement, parameters: mapValues(params, toTyped) }),
        });
      } catch (error) {
        throw new DatabaseError('transport', String(error), {});
      }
      const raw = await response.json().catch(() => null);
      const error = raw && raw.errors && raw.errors[0];
      if (error) throw new DatabaseError('database', error.message, { status: response.status, code: error.code });
      if (!response.ok || !raw || !raw.data) {
        throw new DatabaseError('transport', `HTTP ${response.status}`, { status: response.status });
      }
      return {
        fields: raw.data.fields,
        rows: raw.data.values.map((row) => row.map(fromHttp)),
        counters: raw.counters || null,
        raw,
      };
    },
    async close() {},
  };
}

function boltAdapter({ url, user, password, database = 'neo4j' }) {
  const driver = neo4j.driver(url, neo4j.auth.basic(user, password));
  return {
    name: 'bolt',
    async run(statement, params = {}) {
      const session = driver.session({ database });
      try {
        const result = session.run(statement, params);
        const fields = await result.keys();
        const { records, summary } = await result;
        return {
          fields,
          rows: records.map((record) => fields.map((key) => fromBolt(record.get(key)))),
          counters: summary.counters.containsUpdates() ? summary.counters.updates() : null,
          raw: records.map((record) => record.toObject()),
        };
      } catch (error) {
        // Driver-side failures (connection, protocol, authentication handshake)
        // carry codes outside the server's Neo.* namespace.
        const fromServer = typeof error.code === 'string' && error.code.startsWith('Neo.');
        throw new DatabaseError(fromServer ? 'database' : 'transport', error.message, { code: error.code, gqlStatus: error.gqlStatus });
      } finally {
        await session.close();
      }
    },
    async close() {
      await driver.close();
    },
  };
}

function connect(transport, settings) {
  return transport === 'bolt' ? boltAdapter(settings) : httpAdapter(settings);
}

// ---------------------------------------------------------------------------
// Checks. Each returns { id, transport, status, evidence }.

async function check(id, adapter, fn) {
  try {
    const evidence = await fn();
    return { id, transport: adapter.name, status: 'PASS', evidence };
  } catch (error) {
    return { id, transport: adapter.name, status: 'FAIL', evidence: { error: String(error), kind: error.kind, details: error.details } };
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function transportChecks(adapter) {
  const results = [];
  results.push(await check('scalar', adapter, async () => {
    const r = await adapter.run('RETURN $value AS value', { value: 'phase0' });
    assert(r.fields[0] === 'value' && r.rows[0][0] === 'phase0', `unexpected scalar ${stringify(r.rows)}`);
    return { fields: r.fields, row: r.rows[0] };
  }));
  results.push(await check('graph', adapter, async () => {
    const r = await adapter.run("MATCH (a:Component {key:'b'})-[r:LOCATED_AT]->(c) RETURN a, r, c");
    assert(r.rows.length === 1, `expected one row, got ${r.rows.length}`);
    return { fields: r.fields, row: r.rows[0] };
  }));
  results.push(await check('write', adapter, async () => {
    const created = await adapter.run('CREATE (t:Phase0Probe {via: $via}) RETURN t', { via: adapter.name });
    const removed = await adapter.run('MATCH (t:Phase0Probe) DELETE t RETURN count(*) AS n');
    return { createdCounters: created.counters, removedCounters: removed.counters };
  }));
  return results;
}

// T03: the same read-only statements through both transports must produce
// the same shared representation. Rows are compared as a multiset because
// none of these statements orders its rows.
const T03_CASES = [
  { id: 'G01-nodes', statement: 'MATCH (n) RETURN n' },
  { id: 'G01-triples', statement: 'MATCH (a)-[r]->(b) RETURN a, r, b' },
  { id: 'G01-rels', statement: 'MATCH ()-[r]->() RETURN r' },
  { id: 'G01-path', statement: "MATCH p=(a:Component {key:'a'})-[:CONNECTS_TO]->(b:Component {key:'b'})-[:LOCATED_AT]->(c) RETURN p" },
  { id: 'G01-collect', statement: 'MATCH (n:Component) RETURN collect(n) AS nodes' },
  { id: 'G01-nested', statement: "MATCH (n:Component {key:'a'}) RETURN {entity:n, values:[1, 'x', null]} AS result" },
  { id: 'G01-scalars', statement: "RETURN 42 AS number, 'text' AS string, null AS missing" },
  { id: 'G02-identity', statement: "MATCH (n {key:'a'}) RETURN n, elementId(n) AS eid, id(n) AS numericId" },
  { id: 'G03-typed', statement: "RETURN 9007199254740993 AS largeInteger, 2.5 AS decimal, true AS flag, date('2026-01-02') AS day, datetime('2026-01-02T03:04:05Z') AS timestamp, datetime('2026-01-02T03:04:05[Europe/Stockholm]') AS zoned, localdatetime('2026-01-02T03:04:05') AS local, time('03:04:05.123+01:00') AS clock, localtime('03:04:05') AS localClock, duration('P1DT2H') AS elapsed, duration('PT0.5S') AS short, point({longitude:13.0, latitude:55.6}) AS position, point({x:1, y:2, z:3}) AS cartesian3d, [1,2,3] AS items, {nested:['text',null]} AS structure" },
  { id: 'params', statement: 'RETURN $big AS big, $float AS float, $whole AS whole, $list AS list, $map AS map', params: { big: 9007199254740993n, float: 0.1, whole: 1, list: [1n, 'two', null, 2.5], map: { a: true, n: -3n } } },
];

const sortedRows = (rows) => rows.map((row) => stringify(row)).sort();

/** Run every T03 case through both adapters and report differences. */
async function compareTransports(http, bolt) {
  const results = [];
  for (const c of T03_CASES) {
    const outcome = {};
    for (const adapter of [http, bolt]) {
      try {
        const r = await adapter.run(c.statement, c.params || {});
        outcome[adapter.name] = { fields: r.fields, rows: r.rows };
      } catch (error) {
        outcome[adapter.name] = { error: { kind: error.kind, message: error.message, details: error.details } };
      }
    }
    const [a, b] = [outcome.http, outcome.bolt];
    const same = !a.error && !b.error && stringify(a.fields) === stringify(b.fields) &&
      stringify(sortedRows(a.rows)) === stringify(sortedRows(b.rows));
    const differences = same ? [] : diffRows(a, b);
    results.push({ id: `T03 ${c.id}`, transport: 'http+bolt', status: same ? 'PASS' : 'FAIL', evidence: same ? { fields: a.fields, rowCount: a.rows.length } : { differences, http: a, bolt: b } });
  }
  return results;
}

/** Column-level differences for the first rows, to make a mismatch readable. */
function diffRows(a, b) {
  if (a.error || b.error) return ['error on one or both transports'];
  const out = [];
  const [ra, rb] = [sortedRows(a.rows), sortedRows(b.rows)];
  if (ra.length !== rb.length) out.push(`row count http=${ra.length} bolt=${rb.length}`);
  for (let i = 0; i < Math.min(ra.length, rb.length) && out.length < 10; i++) {
    const [x, y] = [JSON.parse(ra[i]), JSON.parse(rb[i])];
    x.forEach((cell, j) => {
      if (stringify(cell) !== stringify(y[j])) out.push({ row: i, column: a.fields[j], http: cell, bolt: y[j] });
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Page wiring.

let session = { mode: 'static' };

function defaults(transport) {
  if (session.mode === 'embedded') {
    const { protocol, hostname, port } = window.location;
    const effectivePort = port || (protocol === 'https:' ? '443' : '80');
    return transport === 'bolt' ? `bolt://${hostname}:${effectivePort}` : window.location.origin;
  }
  const params = new URLSearchParams(window.location.search);
  return transport === 'bolt'
    ? params.get('bolt') || 'bolt://127.0.0.1:7687'
    : params.get('http') || 'http://127.0.0.1:7474';
}

function settings(transport = $('transport').value) {
  const url = transport === $('transport').value ? $('url').value : defaults(transport);
  return { url, user: $('user').value, password: $('password').value };
}

function show(value) {
  $('output').textContent = stringify(value, 2);
}

async function runQuery() {
  const adapter = connect($('transport').value, settings());
  try {
    const r = await adapter.run($('statement').value, JSON.parse($('parameters').value || '{}'));
    show({ fields: r.fields, rows: r.rows, counters: r.counters, raw: r.raw });
  } catch (error) {
    show({ error: String(error), kind: error.kind, details: error.details });
  } finally {
    await adapter.close();
  }
}

async function runChecks() {
  const adapter = connect($('transport').value, settings());
  try {
    const results = await transportChecks(adapter);
    window.phase0Results = results;
    show(results);
    return results;
  } finally {
    await adapter.close();
  }
}

/** T03 uses the default endpoint of each transport for the current mode. */
async function runComparison() {
  const http = connect('http', settings('http'));
  const bolt = connect('bolt', settings('bolt'));
  try {
    const results = await compareTransports(http, bolt);
    window.phase0Results = results;
    show(results);
    return results;
  } finally {
    await http.close();
    await bolt.close();
  }
}

async function init() {
  try {
    const response = await fetch('relateviz/session');
    if (response.ok) session = await response.json();
  } catch (_) {
    // A generic static server has no session endpoint.
  }
  $('status').textContent = session.mode === 'embedded'
    ? `Native host: ${session.store}${session.readOnly ? ' (read-only)' : ''}`
    : session.mode === 'none' ? 'Native host: no database selected' : 'Static page: direct connection';
  $('url').value = defaults($('transport').value);
  $('transport').addEventListener('change', () => { $('url').value = defaults($('transport').value); });
  $('run').addEventListener('click', runQuery);
  $('checks').addEventListener('click', runChecks);
  $('compare').addEventListener('click', runComparison);
  window.phase0 = { connect, transportChecks, runChecks, runComparison, compareTransports, fromHttp, fromBolt, stringify, session };
  document.body.dataset.ready = 'true';
}

init();
