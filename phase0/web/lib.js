// Phase 0 shared browser code: value normalisation, transport adapters and
// graph extraction. Disposable experiment code, not the production client.
'use strict';

(function () {
  // -------------------------------------------------------------------------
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
  //   temporal      { $type: 'Date' | 'Time' | 'LocalTime' | 'LocalDateTime' |
  //                   'OffsetDateTime' | 'ZonedDateTime', value: ISO text }
  // `id` is the database's element ID string, meaningful only for the current
  // database and connection. Parameters use the same representation.

  const mapValues = (object, fn) => Object.fromEntries(Object.entries(object).map(([k, v]) => [k, fn(v)]));

  /** Temporal text with trailing zeros of fractional seconds removed. */
  const temporal = (type, text) => ({ $type: type, value: text.replace(/\.(\d*?)0+(?=$|[^\d])/, (_, d) => (d ? `.${d}` : '')) });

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

  function durationToIso(d) {
    const secs = Number(d.seconds) + Number(d.nanoseconds) / 1e9;
    return `P${d.months}M${d.days}DT${secs}S`;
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

  /** Encode a shared-representation value as a Query API typed parameter. */
  function toHttp(value) {
    if (value === null || value === undefined) return { $type: 'Null', _value: null };
    if (typeof value === 'bigint') return { $type: 'Integer', _value: value.toString() };
    // Number is Float, BigInt is Integer, as in the shared representation and
    // the Bolt driver.
    if (typeof value === 'number') return { $type: 'Float', _value: String(value) };
    if (typeof value === 'boolean') return { $type: 'Boolean', _value: value };
    if (typeof value === 'string') return { $type: 'String', _value: value };
    if (Array.isArray(value)) return { $type: 'List', _value: value.map(toHttp) };
    switch (value.$type) {
      case 'Duration': return { $type: 'Duration', _value: durationToIso(value) };
      case 'Point': return { $type: 'Point', _value: value.z === undefined
        ? `SRID=${value.srid};POINT (${value.x} ${value.y})` : `SRID=${value.srid};POINT Z (${value.x} ${value.y} ${value.z})` };
      case 'Bytes': return { $type: 'Base64', _value: value.base64 };
      case 'Date': case 'Time': case 'LocalTime': case 'LocalDateTime': case 'OffsetDateTime': case 'ZonedDateTime':
        return { $type: value.$type, _value: value.value };
      default: return { $type: 'Map', _value: mapValues(value, toHttp) };
    }
  }

  const big = (i) => BigInt(i.toString());

  /** Convert one neo4j-driver value to the shared representation. */
  function fromBolt(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'boolean' || typeof v === 'string' || typeof v === 'number') return v;
    if (typeof v === 'bigint' || neo4j.isInt(v)) return BigInt(v.toString());
    if (Array.isArray(v)) return v.map(fromBolt);
    // The driver hydrates PackStream Bytes as Int8Array and packs only Int8Array as Bytes.
    if (v instanceof Int8Array || v instanceof Uint8Array) return { $type: 'Bytes', base64: btoa(String.fromCharCode(...new Uint8Array(v.buffer, v.byteOffset, v.byteLength))) };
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

  /** Convert a shared-representation parameter to a neo4j-driver value. */
  function toBolt(value) {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(toBolt);
    const t = neo4j.types;
    const dt = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:\d{2})?(?:\[(.+)\])?$/;
    const parts = (text) => {
      const m = dt.exec(text);
      if (!m) throw new Error(`unsupported temporal text ${text}`);
      const ns = Number((m[7] || '').padEnd(9, '0') || 0);
      const offset = m[8] === undefined ? undefined : m[8] === 'Z' ? 0 : (m[8][0] === '-' ? -1 : 1) * (Number(m[8].slice(1, 3)) * 3600 + Number(m[8].slice(4, 6)) * 60);
      return { y: Number(m[1]), mo: Number(m[2]), d: Number(m[3]), h: Number(m[4] || 0), mi: Number(m[5] || 0), s: Number(m[6] || 0), ns, offset, zone: m[9] };
    };
    switch (value.$type) {
      case 'Duration': return new t.Duration(value.months, value.days, value.seconds, value.nanoseconds);
      case 'Point': return value.z === undefined ? new t.Point(value.srid, value.x, value.y) : new t.Point(value.srid, value.x, value.y, value.z);
      case 'Bytes': return new Int8Array(Uint8Array.from(atob(value.base64), (c) => c.charCodeAt(0)).buffer);
      case 'Date': { const p = parts(value.value); return new t.Date(p.y, p.mo, p.d); }
      case 'LocalDateTime': { const p = parts(value.value); return new t.LocalDateTime(p.y, p.mo, p.d, p.h, p.mi, p.s, p.ns); }
      case 'OffsetDateTime': { const p = parts(value.value); return new t.DateTime(p.y, p.mo, p.d, p.h, p.mi, p.s, p.ns, p.offset); }
      case 'ZonedDateTime': { const p = parts(value.value); return new t.DateTime(p.y, p.mo, p.d, p.h, p.mi, p.s, p.ns, p.offset, p.zone); }
      default: return mapValues(value, toBolt);
    }
  }

  /** JSON text for display and comparison; BigInt is written as "<digits>n". */
  function stringify(value, space) {
    return JSON.stringify(value, (k, v) => (typeof v === 'bigint' ? `${v}n` : v instanceof Map ? Object.fromEntries(v) : v), space);
  }

  // -------------------------------------------------------------------------
  // Errors. `kind` separates what the UI must present differently:
  //   'transport'  no answer from the database (unreachable, proxy failure)
  //   'auth'       the database refused the credentials
  //   'database'   the database answered with an error for the statement

  class DatabaseError extends Error {
    constructor(kind, message, details) {
      super(message);
      this.kind = kind;
      this.details = details;
    }
  }

  // -------------------------------------------------------------------------
  // Transport adapters. run(statement, params) resolves to
  // { fields, rows, counters, raw } with rows in the shared representation and
  // raw in the transport's own form, or rejects with a DatabaseError.
  // begin() resolves to { run, commit, rollback } for an explicit transaction.

  function httpAdapter({ url, user, password, database = 'neo4j', sessionToken }) {
    const base = `${url.replace(/\/+$/, '')}/db/${encodeURIComponent(database)}/query/v2`;
    const headers = {
      Authorization: 'Basic ' + btoa(`${user}:${password}`),
      'Content-Type': 'application/vnd.neo4j.query',
      Accept: 'application/vnd.neo4j.query',
    };
    if (sessionToken) headers['X-RelateViz-Session'] = sessionToken;

    async function request(method, path, statement, params) {
      let response;
      try {
        response = await fetch(base + path, {
          method,
          headers,
          body: method === 'DELETE' ? undefined : JSON.stringify(statement === undefined ? {} : { statement, parameters: mapValues(params || {}, toHttp) }),
        });
      } catch (error) {
        throw new DatabaseError('transport', String(error), {});
      }
      const raw = await response.json().catch(() => null);
      if (response.headers.get('x-relateviz-proxy-error')) {
        throw new DatabaseError('transport', raw && raw.relatevizProxyError, { status: response.status });
      }
      const error = raw && raw.errors && raw.errors[0];
      if (response.status === 401) throw new DatabaseError('auth', error ? error.message : 'unauthorised', { status: 401, code: error && error.code });
      if (error) throw new DatabaseError('database', error.message, { status: response.status, code: error.code });
      if (!response.ok) throw new DatabaseError('transport', `HTTP ${response.status}`, { status: response.status });
      return raw;
    }

    const result = (raw) => ({
      fields: raw && raw.data ? raw.data.fields : [],
      rows: raw && raw.data ? raw.data.values.map((row) => row.map(fromHttp)) : [],
      counters: (raw && raw.counters) || null,
      raw,
    });

    return {
      name: 'http',
      async run(statement, params) {
        return result(await request('POST', '', statement, params));
      },
      async begin() {
        const opened = await request('POST', '/tx');
        const id = opened.transaction.id;
        return {
          id,
          run: async (statement, params) => result(await request('POST', `/tx/${encodeURIComponent(id)}`, statement, params)),
          commit: async () => result(await request('POST', `/tx/${encodeURIComponent(id)}/commit`)),
          rollback: async () => { await request('DELETE', `/tx/${encodeURIComponent(id)}`); },
        };
      },
      async close() {},
    };
  }

  function boltAdapter({ url, user, password, database = 'neo4j' }) {
    const driver = neo4j.driver(url, neo4j.auth.basic(user, password));

    function failure(error) {
      const code = typeof error.code === 'string' ? error.code : '';
      const kind = code.startsWith('Neo.ClientError.Security.') ? 'auth' : code.startsWith('Neo.') ? 'database' : 'transport';
      return new DatabaseError(kind, error.message, { code: error.code, gqlStatus: error.gqlStatus });
    }

    async function collect(pending) {
      const fields = await pending.keys();
      const { records, summary } = await pending;
      return {
        fields,
        rows: records.map((record) => fields.map((key) => fromBolt(record.get(key)))),
        counters: summary.counters.containsUpdates() || summary.counters.containsSystemUpdates() ? summary.counters.updates() : null,
        raw: records.map((record) => record.toObject()),
      };
    }

    return {
      name: 'bolt',
      async run(statement, params) {
        const session = driver.session({ database });
        try {
          return await collect(session.run(statement, mapValues(params || {}, toBolt)));
        } catch (error) {
          throw failure(error);
        } finally {
          await session.close();
        }
      },
      async begin() {
        const session = driver.session({ database });
        let tx;
        try {
          tx = await session.beginTransaction();
        } catch (error) {
          await session.close();
          throw failure(error);
        }
        const finish = async (fn) => {
          try { await fn(); } catch (error) { throw failure(error); } finally { await session.close(); }
        };
        return {
          run: async (statement, params) => {
            try { return await collect(tx.run(statement, mapValues(params || {}, toBolt))); } catch (error) { throw failure(error); }
          },
          commit: () => finish(() => tx.commit()),
          rollback: () => finish(() => tx.rollback()),
        };
      },
      async close() {
        await driver.close();
      },
    };
  }

  function connect(transport, settings) {
    return transport === 'bolt' ? boltAdapter(settings) : httpAdapter(settings);
  }

  // -------------------------------------------------------------------------
  // Graph extraction (G01). Walks every value of a result, including lists,
  // maps and paths, and keeps one entry per element ID. Relationship endpoints
  // that the result did not include are listed in `missing`.

  function extractGraph(rows, graph = { nodes: new Map(), relationships: new Map() }) {
    const visit = (v) => {
      if (v === null || typeof v !== 'object') return;
      if (Array.isArray(v)) return v.forEach(visit);
      if (v.$type === 'Node') { graph.nodes.set(v.id, v); return; }
      if (v.$type === 'Relationship') { graph.relationships.set(v.id, v); return; }
      if (v.$type === 'Path') { v.nodes.forEach(visit); v.relationships.forEach(visit); return; }
      if (v.$type) return;
      Object.values(v).forEach(visit);
    };
    rows.forEach(visit);
    graph.missing = new Set();
    for (const r of graph.relationships.values()) {
      for (const id of [r.start, r.end]) if (!graph.nodes.has(id)) graph.missing.add(id);
    }
    return graph;
  }

  // -------------------------------------------------------------------------
  // Check helpers. A check returns { id, transport, status, evidence }.

  async function check(id, transport, fn) {
    try {
      const evidence = await fn();
      return { id, transport, status: 'PASS', evidence };
    } catch (error) {
      return { id, transport, status: 'FAIL', evidence: { error: String(error.message || error), kind: error.kind, details: error.details } };
    }
  }

  function assert(condition, message) {
    if (!condition) throw new Error(message);
  }

  /** Expect `promise` to reject; resolves to the DatabaseError. */
  async function rejects(promise, message) {
    try {
      await promise;
    } catch (error) {
      return error;
    }
    throw new Error(message);
  }

  const sameSet = (a, b) => a.length === b.length && [...a].sort().join('\u0000') === [...b].sort().join('\u0000');

  /**
   * A Cypher expression and parameters that write `value` with its type on
   * either transport. The HTTP Query API folds typed temporal parameters to
   * ISO strings (documented), so temporal and duration values are built in
   * Cypher from plain parameters; other values pass straight through.
   */
  function writeExpression(name, value) {
    const constructors = { Date: 'date', LocalDateTime: 'localdatetime', OffsetDateTime: 'datetime', ZonedDateTime: 'datetime', LocalTime: 'localtime', Time: 'time' };
    if (value && constructors[value.$type]) {
      return { expression: constructors[value.$type] + '($' + name + ')', parameters: { [name]: value.value } };
    }
    if (value && value.$type === 'Duration') {
      const [m, d, s, n] = ['M', 'D', 'S', 'N'].map((suffix) => name + suffix);
      return {
        expression: `duration({months: $${m}, days: $${d}, seconds: $${s}, nanoseconds: $${n}})`,
        parameters: { [m]: value.months, [d]: value.days, [s]: value.seconds, [n]: value.nanoseconds },
      };
    }
    return { expression: '$' + name, parameters: { [name]: value } };
  }

  window.phase0 = Object.assign(window.phase0 || {}, {
    fromHttp, toHttp, fromBolt, toBolt, stringify, mapValues, writeExpression,
    DatabaseError, connect, extractGraph, check, assert, rejects, sameSet,
    suites: {},
  });
})();
