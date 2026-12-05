// Phase 0 browser test page. Disposable: transport adapters and checks for
// PHASE0.md experiments, not production application code.
'use strict';

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Transport adapters. Each exposes run(statement, params) returning
// { fields, rows, counters, raw } with values left in the transport's own
// representation, and close().

/** Encode a JavaScript value as a Query API typed parameter envelope. */
function toTyped(value) {
  if (value === null || value === undefined) return { $type: 'Null', _value: null };
  if (typeof value === 'bigint') return { $type: 'Integer', _value: value.toString() };
  if (typeof value === 'number') {
    return Number.isInteger(value)
      ? { $type: 'Integer', _value: String(value) }
      : { $type: 'Float', _value: String(value) };
  }
  if (typeof value === 'boolean') return { $type: 'Boolean', _value: value };
  if (typeof value === 'string') return { $type: 'String', _value: value };
  if (Array.isArray(value)) return { $type: 'List', _value: value.map(toTyped) };
  return {
    $type: 'Map',
    _value: Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toTyped(v)])),
  };
}

class DatabaseError extends Error {
  constructor(message, details) {
    super(message);
    this.details = details;
  }
}

function httpAdapter({ url, user, password, database = 'neo4j' }) {
  const base = url.replace(/\/+$/, '');
  const authorization = 'Basic ' + btoa(`${user}:${password}`);
  return {
    name: 'http',
    async run(statement, params = {}) {
      const parameters = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, toTyped(v)]));
      const response = await fetch(`${base}/db/${encodeURIComponent(database)}/query/v2`, {
        method: 'POST',
        headers: {
          Authorization: authorization,
          'Content-Type': 'application/vnd.neo4j.query',
          Accept: 'application/vnd.neo4j.query',
        },
        body: JSON.stringify({ statement, parameters }),
      });
      const raw = await response.json().catch(() => null);
      if (!response.ok || (raw && raw.errors && raw.errors.length)) {
        throw new DatabaseError(`HTTP ${response.status}`, { status: response.status, body: raw });
      }
      return { fields: raw.data.fields, rows: raw.data.values, counters: raw.counters || null, raw };
    },
    async close() {},
  };
}

function boltAdapter({ url, user, password, database = 'neo4j' }) {
  const driver = neo4j.driver(url, neo4j.auth.basic(user, password), { disableLosslessIntegers: false });
  return {
    name: 'bolt',
    async run(statement, params = {}) {
      const session = driver.session({ database });
      try {
        const result = await session.run(statement, params);
        return {
          fields: result.records.length ? result.records[0].keys : [],
          rows: result.records.map((record) => record.keys.map((key) => record.get(key))),
          counters: result.summary.counters.updates(),
          raw: result,
        };
      } catch (error) {
        throw new DatabaseError(error.message, { code: error.code, gqlStatus: error.gqlStatus });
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
    return { id, transport: adapter.name, status: 'FAIL', evidence: { error: String(error), details: error.details } };
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function transportChecks(adapter) {
  const results = [];
  results.push(await check('scalar', adapter, async () => {
    const r = await adapter.run('RETURN $value AS value', { value: 'phase0' });
    const value = adapter.name === 'http' ? r.rows[0][0]._value : r.rows[0][0];
    assert(r.fields[0] === 'value' && value === 'phase0', `unexpected scalar ${JSON.stringify(r.rows)}`);
    return { fields: r.fields, row: r.rows[0] };
  }));
  results.push(await check('graph', adapter, async () => {
    const r = await adapter.run(
      "MATCH (a:Component {key:'b'})-[r:LOCATED_AT]->(c) RETURN a, r, c");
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

function settings() {
  return { url: $('url').value, user: $('user').value, password: $('password').value };
}

function show(value) {
  $('output').textContent = JSON.stringify(value, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2);
}

async function runQuery() {
  const adapter = connect($('transport').value, settings());
  try {
    const r = await adapter.run($('statement').value, JSON.parse($('parameters').value || '{}'));
    show({ fields: r.fields, rows: r.rows, counters: r.counters });
  } catch (error) {
    show({ error: String(error), details: error.details });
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
  window.phase0 = { connect, transportChecks, runChecks, session };
  document.body.dataset.ready = 'true';
}

init();
