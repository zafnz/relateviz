// Issue #15 checks: ADR-0010's value representation on the pinned Relate
// revision, over the HTTP Query API (typed media type) and Bolt (the pinned
// neo4j-driver), against `relate serve` (direct) and the embedded host
// (src/main.rs). Disposable experiment code.
//
// Usage: node scripts/run-checks.js <relate-binary> <embedded-host-binary> <work-dir>
// Writes evidence/results.json and prints a summary.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const neo4j = require('neo4j-driver');

const [relateBin, hostBin, workDir] = process.argv.slice(2);
if (!relateBin || !hostBin || !workDir) {
  console.error('usage: run-checks.js <relate-binary> <embedded-host-binary> <work-dir>');
  process.exit(2);
}
const USER = 'u15';
const PASSWORD = 'issue-15-test-only';

// ---------------------------------------------------------------------------
// The shared representation of ADR-0010, implemented independently of the
// Phase 0 prototype so the ADR's own claims are what gets tested.
//   Integer  BigInt          Float  Number (NaN, ±Infinity, -0 included)
//   temporal { $type, value }   canonical text, trailing fractional zeros removed
//   Duration { $type, months, days, seconds, nanoseconds }   BigInt
//   Point    { $type, srid, coordinates }
//   Bytes    { $type, base64 }
//   UUID     { $type, value }          Vector { $type, coordinateType, coordinates }
//   Node / Relationship are reduced to their properties here (ADR-0011's
//   business, not this issue's).

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

/** Shared check run before either adapter sends anything. */
function checkParameter(value, where = '$') {
  if (typeof value === 'bigint' && (value < INT64_MIN || value > INT64_MAX)) {
    throw new RangeError(`parameter ${where}: integer ${value} is outside the signed 64-bit range`);
  }
  if (Array.isArray(value)) value.forEach((v, i) => checkParameter(v, `${where}[${i}]`));
  else if (value && typeof value === 'object' && !value.$type) {
    for (const [k, v] of Object.entries(value)) checkParameter(v, `${where}.${k}`);
  }
}

const trimFraction = (text) => text.replace(/\.(\d*?)0+(?=$|[^\d])/, (_, d) => (d ? `.${d}` : ''));
const temporal = (type, text) => ({ $type: type, value: trimFraction(text) });
const TEMPORAL = ['Date', 'Time', 'LocalTime', 'LocalDateTime', 'OffsetDateTime', 'ZonedDateTime'];

/** Float text that keeps the sign of -0 and spells the special values. */
function floatText(n) {
  if (Number.isNaN(n)) return 'NaN';
  if (n === Infinity) return 'Infinity';
  if (n === -Infinity) return '-Infinity';
  if (Object.is(n, -0)) return '-0.0';
  return String(n);
}

function parseIsoDuration(text) {
  const m = /^P(?:(-?\d+)Y)?(?:(-?\d+)M)?(?:(-?\d+)W)?(?:(-?\d+)D)?(?:T(?:(-?\d+)H)?(?:(-?\d+)M)?(?:(-?)(\d+)(?:\.(\d{1,9}))?S)?)?$/.exec(text);
  if (!m) return { $type: 'Duration', unparsed: text };
  const n = (s) => BigInt(s || 0);
  const sign = m[7] === '-' ? -1n : 1n;
  const total = sign * (n(m[8]) * 1000000000n + BigInt((m[9] || '').padEnd(9, '0') || 0))
    + (n(m[5]) * 3600n + n(m[6]) * 60n) * 1000000000n;
  return {
    $type: 'Duration',
    months: n(m[1]) * 12n + n(m[2]),
    days: n(m[3]) * 7n + n(m[4]),
    seconds: floorDiv(total, 1000000000n),
    nanoseconds: total - floorDiv(total, 1000000000n) * 1000000000n,
  };
}
const floorDiv = (a, b) => (a / b) - ((a % b !== 0n && (a < 0n) !== (b < 0n)) ? 1n : 0n);

function durationText(d) {
  const total = d.seconds * 1000000000n + d.nanoseconds;
  const neg = total < 0n;
  const abs = neg ? -total : total;
  const frac = (abs % 1000000000n).toString().padStart(9, '0').replace(/0+$/, '');
  return `P${d.months}M${d.days}DT${neg ? '-' : ''}${abs / 1000000000n}${frac ? `.${frac}` : ''}S`;
}

function parseEwkt(text) {
  const m = /^SRID=(\d+);POINT(?: Z)? \(([^)]*)\)$/.exec(text);
  if (!m) return { $type: 'Point', unparsed: text };
  return { $type: 'Point', srid: Number(m[1]), coordinates: m[2].trim().split(/\s+/).map(Number) };
}

const mapValues = (o, fn) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fn(v)]));

function fromHttp(value) {
  const { $type: type, _value: v } = value;
  switch (type) {
    case 'Null': return null;
    case 'Boolean': case 'String': return v;
    case 'Integer': return BigInt(v);
    case 'Float': return Number(v);
    case 'List': return v.map(fromHttp);
    case 'Map': return mapValues(v, fromHttp);
    case 'Node': return { $type: 'Node', properties: mapValues(v._properties, fromHttp) };
    case 'Relationship': return { $type: 'Relationship', properties: mapValues(v._properties, fromHttp) };
    case 'Duration': return parseIsoDuration(v);
    case 'Point': return parseEwkt(v);
    case 'UUID': return { $type: 'UUID', value: v };
    case 'Vector': return {
      $type: 'Vector', coordinateType: v.coordinatesType,
      coordinates: v.coordinates.map((c) => (/^INT/.test(v.coordinatesType) ? BigInt(c) : Number(c))),
    };
    case 'Base64': return { $type: 'Bytes', base64: v };
    default:
      if (TEMPORAL.includes(type)) return temporal(type, v);
      return { $type: `unknown:${type}`, raw: v };
  }
}

function toHttp(value) {
  if (value === null || value === undefined) return { $type: 'Null', _value: null };
  if (typeof value === 'bigint') return { $type: 'Integer', _value: value.toString() };
  if (typeof value === 'number') return { $type: 'Float', _value: floatText(value) };
  if (typeof value === 'boolean') return { $type: 'Boolean', _value: value };
  if (typeof value === 'string') return { $type: 'String', _value: value };
  if (Array.isArray(value)) return { $type: 'List', _value: value.map(toHttp) };
  switch (value.$type) {
    case 'Duration': return { $type: 'Duration', _value: durationText(value) };
    case 'Point': return { $type: 'Point', _value: `SRID=${value.srid};POINT${value.coordinates.length === 3 ? ' Z' : ''} (${value.coordinates.map(floatText).join(' ')})` };
    case 'UUID': return { $type: 'UUID', _value: value.value };
    case 'Vector': return { $type: 'Vector', _value: { coordinatesType: value.coordinateType, coordinates: value.coordinates.map((c) => (typeof c === 'bigint' ? c.toString() : floatText(c))) } };
    case 'Bytes': return { $type: 'Base64', _value: value.base64 };
    default:
      if (TEMPORAL.includes(value.$type)) return { $type: value.$type, _value: value.value };
      return { $type: 'Map', _value: mapValues(value, toHttp) };
  }
}

function fromBolt(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean' || typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint') return v;
  if (neo4j.isInt(v)) return BigInt(v.toString());
  if (Array.isArray(v)) return v.map(fromBolt);
  if (v instanceof Int8Array) return { $type: 'Bytes', base64: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64') };
  if (neo4j.isNode(v)) return { $type: 'Node', properties: mapValues(v.properties, fromBolt) };
  if (neo4j.isRelationship(v)) return { $type: 'Relationship', properties: mapValues(v.properties, fromBolt) };
  if (neo4j.isDuration(v)) {
    return { $type: 'Duration', months: BigInt(v.months.toString()), days: BigInt(v.days.toString()), seconds: BigInt(v.seconds.toString()), nanoseconds: BigInt(v.nanoseconds.toString()) };
  }
  if (neo4j.isPoint(v)) return { $type: 'Point', srid: Number(v.srid), coordinates: v.z === undefined ? [v.x, v.y] : [v.x, v.y, v.z] };
  if (neo4j.isDate(v)) return temporal('Date', v.toString());
  if (neo4j.isLocalTime(v)) return temporal('LocalTime', v.toString());
  if (neo4j.isTime(v)) return temporal('Time', v.toString());
  if (neo4j.isLocalDateTime(v)) return temporal('LocalDateTime', v.toString());
  if (neo4j.isDateTime(v)) return temporal(v.timeZoneId ? 'ZonedDateTime' : 'OffsetDateTime', v.toString());
  return mapValues(v, fromBolt);
}

const ISO = /^(-?\d{4,})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(Z|[+-]\d{2}:\d{2})?(?:\[(.+)\])?$/;
const TIME = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:\d{2})?$/;
const offsetSeconds = (o) => (o === undefined ? undefined : o === 'Z' ? 0 : (o[0] === '-' ? -1 : 1) * (Number(o.slice(1, 3)) * 3600 + Number(o.slice(4, 6)) * 60));
const nanos = (f) => Number((f || '').padEnd(9, '0') || 0);

function toBolt(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(toBolt);
  const t = neo4j.types;
  switch (value.$type) {
    case 'Duration': return new t.Duration(neo4j.int(value.months.toString()), neo4j.int(value.days.toString()), neo4j.int(value.seconds.toString()), neo4j.int(value.nanoseconds.toString()));
    case 'Point': return new t.Point(value.srid, ...value.coordinates);
    case 'Bytes': return new Int8Array(Buffer.from(value.base64, 'base64'));
    // Bolt has no UUID or vector structure: the adapter can only send text.
    case 'UUID': return value.value;
    case 'Vector': return value.coordinates;
    case 'Time': case 'LocalTime': {
      const m = TIME.exec(value.value);
      return value.$type === 'Time'
        ? new t.Time(+m[1], +m[2], +(m[3] || 0), nanos(m[4]), offsetSeconds(m[5]))
        : new t.LocalTime(+m[1], +m[2], +(m[3] || 0), nanos(m[4]));
    }
    case 'Date': case 'LocalDateTime': case 'OffsetDateTime': case 'ZonedDateTime': {
      const m = ISO.exec(value.value);
      const [y, mo, d, h, mi, s, ns] = [+m[1], +m[2], +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0), nanos(m[7])];
      if (value.$type === 'Date') return new t.Date(y, mo, d);
      if (value.$type === 'LocalDateTime') return new t.LocalDateTime(y, mo, d, h, mi, s, ns);
      if (value.$type === 'OffsetDateTime') return new t.DateTime(y, mo, d, h, mi, s, ns, offsetSeconds(m[8]));
      return new t.DateTime(y, mo, d, h, mi, s, ns, offsetSeconds(m[8]), m[9]);
    }
    default: return mapValues(value, toBolt);
  }
}

/** Canonical text of a shared value for comparison; marks BigInt and -0. */
function show(value) {
  return JSON.stringify(value, (k, v) => {
    if (typeof v === 'bigint') return `${v}n`;
    if (typeof v === 'number') return Object.is(v, -0) ? '-0' : Number.isFinite(v) ? v : String(v);
    return v;
  });
}

// ---------------------------------------------------------------------------
// Adapters

function httpAdapter(port) {
  const url = `http://127.0.0.1:${port}/db/neo4j/query/v2`;
  const auth = 'Basic ' + Buffer.from(`${USER}:${PASSWORD}`).toString('base64');
  async function raw(statement, parameters) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/vnd.neo4j.query', Accept: 'application/vnd.neo4j.query' },
      body: JSON.stringify({ statement, parameters }),
    });
    return { status: response.status, body: await response.json() };
  }
  return {
    name: 'http',
    raw,
    async run(statement, params = {}) {
      checkParameter(params);
      const r = await raw(statement, mapValues(params, toHttp));
      if (r.body.errors && r.body.errors.length) {
        const e = new Error(r.body.errors[0].message);
        e.code = r.body.errors[0].code; e.status = r.status;
        throw e;
      }
      return { fields: r.body.data.fields, rows: r.body.data.values.map((row) => row.map(fromHttp)), wire: r.body.data.values };
    },
  };
}

function boltAdapter(port) {
  const driver = neo4j.driver(`bolt://127.0.0.1:${port}`, neo4j.auth.basic(USER, PASSWORD), { useBigInt: true, disableLosslessIntegers: false });
  return {
    name: 'bolt',
    driver,
    async rawRun(statement, params) {
      const session = driver.session();
      try { return await session.run(statement, params); } finally { await session.close(); }
    },
    async run(statement, params = {}) {
      checkParameter(params);
      const session = driver.session();
      try {
        const result = await session.run(statement, mapValues(params, toBolt));
        const fields = result.records.length ? result.records[0].keys : [];
        return {
          fields,
          rows: result.records.map((rec) => rec.keys.map((k) => fromBolt(rec.get(k)))),
          wire: result.records.map((rec) => rec.keys.map((k) => describeDriverValue(rec.get(k)))),
        };
      } finally { await session.close(); }
    },
    close: () => driver.close(),
  };
}

/** What the driver handed the application, for the evidence. */
function describeDriverValue(v) {
  if (v === null) return null;
  if (Array.isArray(v)) return v.map(describeDriverValue);
  if (typeof v === 'bigint') return { js: 'bigint', value: `${v}n` };
  if (typeof v === 'number') return { js: 'number', value: Object.is(v, -0) ? '-0' : String(v) };
  if (typeof v === 'string') return { js: 'string', value: v };
  if (v instanceof Int8Array) return { js: 'Int8Array', value: Array.from(v) };
  if (v && v.constructor && v.constructor.name !== 'Object') return { js: v.constructor.name, value: String(v) };
  return { js: typeof v, value: show(v) };
}

// ---------------------------------------------------------------------------
// Servers

async function waitFor(port) {
  for (let i = 0; i < 100; i++) {
    try { await fetch(`http://127.0.0.1:${port}/`); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error(`port ${port} never answered`);
}

async function startTarget(name, httpPort, boltPort) {
  const store = path.join(workDir, `${name}-${Date.now()}.rl`);
  const child = name === 'direct'
    ? spawn(relateBin, ['serve', '--database', store, '--http', String(httpPort), '--bolt', String(boltPort), '--auth', `${USER}:${PASSWORD}`], { stdio: ['ignore', 'ignore', 'pipe'] })
    : spawn(hostBin, [store, String(httpPort), String(boltPort), USER, PASSWORD], { stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', () => {});
  await waitFor(httpPort);
  return { name, store, child };
}

// ---------------------------------------------------------------------------
// Checks. Each returns per-transport observations; `compare` lists the
// observation keys whose shared form must match across transports, and
// `expect` is an optional per-transport predicate.

const T = (type, value) => ({ $type: type, value });
const settle = async (fn) => { try { return { ok: await fn() }; } catch (e) { return { error: { message: e.message, code: e.code, status: e.status, name: e.name } }; } };

const TEMPORALS = {
  Date: T('Date', '2024-02-29'),
  LocalTime: T('LocalTime', '23:59:58.123456789'),
  Time: T('Time', '03:04:05.12+01:00'),
  LocalDateTime: T('LocalDateTime', '1969-12-31T23:59:59.000000001'),
  OffsetDateTime: T('OffsetDateTime', '2024-06-01T12:00:00.5-05:30'),
  ZonedDateTime: T('ZonedDateTime', '2024-03-31T03:30:00.25+02:00[Europe/Paris]'),
};
const TEMPORAL_LITERALS = {
  Date: "date('2024-02-29')",
  LocalTime: "localtime('23:59:58.123456789')",
  Time: "time('03:04:05.120+01:00')",
  LocalDateTime: "localdatetime('1969-12-31T23:59:59.000000001')",
  OffsetDateTime: "datetime('2024-06-01T12:00:00.500-05:30')",
  ZonedDateTime: "datetime('2024-03-31T03:30:00.250+02:00[Europe/Paris]')",
};
const DURATIONS = {
  nanosecond: { literal: "duration('PT0.000000001S')", value: { $type: 'Duration', months: 0n, days: 0n, seconds: 0n, nanoseconds: 1n } },
  negativeHalfSecond: { literal: "duration('PT-0.5S')", value: { $type: 'Duration', months: 0n, days: 0n, seconds: -1n, nanoseconds: 500000000n } },
  mixed: { literal: "duration('P1Y2M3DT4H5M6.789S')", value: { $type: 'Duration', months: 14n, days: 3n, seconds: 14706n, nanoseconds: 789000000n } },
};
const POINTS = {
  cartesian2d: { literal: 'point({x: 1.5, y: -2.25})', value: { $type: 'Point', srid: 7203, coordinates: [1.5, -2.25] } },
  cartesian3d: { literal: 'point({x: 1.5, y: -2.25, z: 3})', value: { $type: 'Point', srid: 9157, coordinates: [1.5, -2.25, 3] } },
  wgs84_2d: { literal: 'point({longitude: 13.4, latitude: 52.52})', value: { $type: 'Point', srid: 4326, coordinates: [13.4, 52.52] } },
  wgs84_3d: { literal: 'point({longitude: 13.4, latitude: 52.52, height: 34})', value: { $type: 'Point', srid: 4979, coordinates: [13.4, 52.52, 34] } },
};

async function checks(adapters) {
  const out = {};
  let seq = 0;
  const each = async (fn) => Object.fromEntries(await Promise.all(adapters.map(async (a) => [a.name, await settle(() => fn(a))])));
  // A stored round trip: write the parameter as a property, read it back
  // with its valueType, in a fresh statement.
  const stored = async (a, value) => {
    const key = `k${++seq}-${a.name}`;
    await a.run('CREATE (:T15 {key: $key, v: $v})', { key, v: value });
    const r = await a.run('MATCH (n:T15 {key: $key}) RETURN n.v AS v, valueType(n.v) AS type', { key });
    return { value: show(r.rows[0][0]), type: r.rows[0][1], wire: r.wire[0][0] };
  };
  const param = async (a, value) => {
    const r = await a.run('RETURN $v AS v, valueType($v) AS type', { v: value });
    return { value: show(r.rows[0][0]), type: r.rows[0][1], wire: r.wire[0][0] };
  };

  // 1. Integers above 2^53.
  const big = 9007199254740993n;
  out.bigLiteral = await each(async (a) => { const r = await a.run('RETURN 9007199254740993 AS i'); return { value: show(r.rows[0][0]) }; });
  out.bigParam = await each((a) => param(a, big));
  out.bigStored = await each((a) => stored(a, big));
  out.int64Limits = await each(async (a) => ({ max: await param(a, INT64_MAX), min: await param(a, INT64_MIN) }));
  // 2^63 is rejected by the shared check before either adapter sends it.
  out.outOfRangeShared = await each(async (a) => {
    const r = {};
    for (const v of [2n ** 63n, -(2n ** 63n) - 1n]) {
      const s = await settle(() => a.run('RETURN $v AS v', { v }));
      r[`${v}`] = s.error ? `${s.error.name}: ${s.error.message}` : `sent: ${show(s.ok.rows)}`;
    }
    return r;
  });

  // 2. Integer and Float stay distinct.
  out.intVersusFloat = await each(async (a) => ({
    bigint1: await param(a, 1n), number1: await param(a, 1),
    bigint1Stored: await stored(a, 1n), number1Stored: await stored(a, 1),
  }));

  // 3. Non-finite floats and -0.
  out.specialFloats = await each(async (a) => {
    const r = {};
    for (const [name, v] of [['NaN', NaN], ['Infinity', Infinity], ['-Infinity', -Infinity], ['-0', -0]]) {
      const p = await a.run('RETURN $v AS v, valueType($v) AS type, 1.0 / $v AS reciprocal', { v });
      r[name] = { param: show(p.rows[0][0]), type: p.rows[0][1], reciprocal: show(p.rows[0][2]), stored: await stored(a, v) };
    }
    const lit = await a.run('RETURN 0.0 / 0.0 AS nan, 1.0 / 0.0 AS inf, -1.0 / 0.0 AS ninf, -0.0 AS nz');
    r.literals = show(lit.rows[0]);
    return r;
  });

  // 4. Every temporal type: literal results, typed parameters and stored
  // properties, each with its valueType.
  out.temporals = await each(async (a) => {
    const r = {};
    for (const [type, value] of Object.entries(TEMPORALS)) {
      const lit = await a.run(`RETURN ${TEMPORAL_LITERALS[type]} AS v`);
      r[type] = { literal: show(lit.rows[0][0]), literalWire: lit.wire[0][0], param: await param(a, value), stored: await stored(a, value) };
    }
    return r;
  });
  out.durations = await each(async (a) => {
    const r = {};
    for (const [name, d] of Object.entries(DURATIONS)) {
      const lit = await a.run(`RETURN ${d.literal} AS v`);
      r[name] = { literal: show(lit.rows[0][0]), literalWire: lit.wire[0][0], param: await param(a, d.value), stored: await stored(a, d.value) };
    }
    return r;
  });
  out.points = await each(async (a) => {
    const r = {};
    for (const [name, p] of Object.entries(POINTS)) {
      const lit = await a.run(`RETURN ${p.literal} AS v`);
      r[name] = { literal: show(lit.rows[0][0]), literalWire: lit.wire[0][0], param: await param(a, p.value), stored: await stored(a, p.value) };
    }
    return r;
  });

  // 5. Byte arrays, UUIDs and vectors in results.
  out.uuid = await each(async (a) => {
    const lit = await a.run("RETURN uuid() IS NOT NULL AS ok, valueType(uuid()) AS type, toString('6f9619ff-8b86-d011-b42d-00cf4fc964ff') AS s");
    const key = `uuid-${a.name}`;
    await a.run("CREATE (:T15 {key: $key, v: uuid('6F9619FF-8B86-D011-B42D-00CF4FC964FF'), s: '6f9619ff-8b86-d011-b42d-00cf4fc964ff'})", { key });
    const r = await a.run('MATCH (n:T15 {key: $key}) RETURN n.v AS v, valueType(n.v) AS type, n.s AS s, valueType(n.s) AS stype', { key });
    return {
      literalType: lit.rows[0][1], storedUuid: { value: show(r.rows[0][0]), type: r.rows[0][1], wire: r.wire[0][0] },
      storedText: { value: show(r.rows[0][2]), type: r.rows[0][3], wire: r.wire[0][2] },
      param: await param(a, { $type: 'UUID', value: '6f9619ff-8b86-d011-b42d-00cf4fc964ff' }),
    };
  });
  out.vector = await each(async (a) => {
    const r = {};
    for (const [name, expr] of [['float32', 'vector([1.5, -2.0, 3.25], 3, FLOAT32)'], ['float64', 'vector([0.1, 0.2], 2, FLOAT64)'], ['int8', 'vector([1, -2, 127], 3, INT8)'], ['int64', 'vector([9007199254740993, 2], 2, INT64)']]) {
      const lit = await a.run(`RETURN ${expr} AS v, valueType(${expr}) AS type`);
      r[name] = { value: show(lit.rows[0][0]), type: lit.rows[0][1], wire: lit.wire[0][0] };
    }
    const key = `vec-${a.name}`;
    await a.run('CREATE (:T15 {key: $key, v: vector([1.5, -2.0], 2, FLOAT32)})', { key });
    const s = await a.run('MATCH (n:T15 {key: $key}) RETURN n.v AS v, valueType(n.v) AS type', { key });
    r.stored = { value: show(s.rows[0][0]), type: s.rows[0][1], wire: s.wire[0][0] };
    r.param = await param(a, { $type: 'Vector', coordinateType: 'FLOAT32', coordinates: [1.5, -2] });
    // An INT64 vector built from a typed parameter, not from vector(): over
    // HTTP the typed decoder packs the coordinates exactly.
    r.int64Param = await param(a, { $type: 'Vector', coordinateType: 'INT64', coordinates: [9007199254740993n, 2n] });
    return r;
  });
  out.bytes = await each(async (a) => {
    const value = { $type: 'Bytes', base64: Buffer.from([0, 1, 254, 255]).toString('base64') };
    const p = await settle(() => param(a, value));
    const s = await settle(() => stored(a, value));
    return { param: p, stored: s };
  });
  return out;
}

// Raw transport behaviour without the shared check, and the typed-dialect
// tightenings of Relate ADR-0743.
async function rawChecks(http, bolt) {
  const r = { http: {}, bolt: {} };
  const h = async (name, parameters, statement = 'RETURN $v AS v, valueType($v) AS type') => {
    const res = await http.raw(statement, parameters);
    r.http[name] = { status: res.status, body: res.body.errors ? res.body.errors : res.body.data.values };
  };
  await h('integer 2^63', { v: { $type: 'Integer', _value: '9223372036854775808' } });
  await h('integer as JSON number', { v: { $type: 'Integer', _value: 5 } });
  await h('float as JSON number', { v: { $type: 'Float', _value: 1.5 } });
  await h('float "inf"', { v: { $type: 'Float', _value: 'inf' } });
  await h('float "1e999"', { v: { $type: 'Float', _value: '1e999' } });
  await h('float "-0"', { v: { $type: 'Float', _value: '-0' } }, 'RETURN $v AS v, 1.0 / $v AS r');
  await h('legacy point object', { v: { $type: 'Point', _value: { coordinates: [1, 2], crs: { srid: 7203 } } } });
  await h('Base64 parameter', { v: { $type: 'Base64', _value: 'AAH+/w==' } });
  await h('uppercase UUID', { v: { $type: 'UUID', _value: '6F9619FF-8B86-D011-B42D-00CF4FC964FF' } });
  await h('vector INTEGER8 alias', { v: { $type: 'Vector', _value: { coordinatesType: 'INTEGER8', coordinates: ['1'] } } });
  await h('vector INT8 out of range', { v: { $type: 'Vector', _value: { coordinatesType: 'INT8', coordinates: ['300'] } } });
  await h('ZonedDateTime in a DST gap', { v: { $type: 'ZonedDateTime', _value: '2024-03-31T02:30:00+02:00[Europe/Paris]' } });

  const b = async (name, params, statement = 'RETURN $v AS v, valueType($v) AS type') => {
    try {
      const res = await bolt.rawRun(statement, params);
      r.bolt[name] = { ok: res.records.map((rec) => rec.keys.map((k) => describeDriverValue(rec.get(k)))) };
    } catch (e) {
      r.bolt[name] = { error: `${e.name}: ${e.message}`, code: e.code };
    }
  };
  await b('BigInt 2^63', { v: 2n ** 63n });
  await b('BigInt -2^63-1', { v: -(2n ** 63n) - 1n });
  await b('BigInt 2^64', { v: 2n ** 64n });
  await b('BigInt 2^63-1', { v: 2n ** 63n - 1n });
  await b('Number -0', { v: -0 }, 'RETURN $v AS v, 1.0 / $v AS r');
  await b('Number 2^53+2 (unsafe)', { v: 2 ** 53 + 2 });
  await b('Uint8Array', { v: new Uint8Array([0, 1, 254, 255]) });
  await b('UUID text', { v: '6f9619ff-8b86-d011-b42d-00cf4fc964ff' });
  return r;
}

// Pass or fail for each item of ADR-0010's Verification (and the issue's
// extra questions), computed from the observations above.
function verdicts(results, raw) {
  const both = (check, fn) => ['http', 'bolt'].every((t) => results[check][t].ok && fn(results[check][t].ok, t));
  const same = (check, pick) => show(pick(results[check].http.ok)) === show(pick(results[check].bolt.ok));
  const forms = (o) => mapValues(o, (v) => [v.literal, v.param.value, v.param.type, v.stored.value, v.stored.type]);
  const typed = (o, type) => Object.values(o).every((v) => v.param.type.startsWith(type) && v.stored.type.startsWith(type) && v.param.value === v.literal && v.stored.value === v.literal);
  return {
    '1 integer above 2^53 exact (result, parameter, stored)': both('bigLiteral', (o) => o.value === '"9007199254740993n"')
      && both('bigParam', (o) => o.value === '"9007199254740993n"' && o.type === 'INTEGER NOT NULL')
      && both('bigStored', (o) => o.value === '"9007199254740993n"' && o.type === 'INTEGER NOT NULL'),
    '1 2^63 rejected before sending, same error on both': same('outOfRangeShared', (o) => o) && both('outOfRangeShared', (o) => Object.values(o).every((m) => m.startsWith('RangeError'))),
    '2 BigInt 1 is Integer, Number 1 is Float (parameter and stored)': both('intVersusFloat', (o) => o.bigint1.type === 'INTEGER NOT NULL' && o.bigint1Stored.type === 'INTEGER NOT NULL' && o.number1.type === 'FLOAT NOT NULL' && o.number1Stored.type === 'FLOAT NOT NULL'),
    '3 NaN, Infinity, -Infinity and -0 round-trip (parameter and stored)': both('specialFloats', (o) => ['NaN', 'Infinity', '-Infinity', '-0'].every((k) => o[k].param === `"${k}"` && o[k].stored.value === `"${k}"` && o[k].type === 'FLOAT NOT NULL'))
      && both('specialFloats', (o) => o['-0'].reciprocal === '"-Infinity"'),
    '4 every temporal type: same on both transports, typed parameters stored with their type': same('temporals', forms)
      && both('temporals', (o) => Object.entries(o).every(([type, v]) => v.literal.includes(`"$type":"${type}"`) && v.param.value === v.literal && v.stored.value === v.literal && !v.stored.type.startsWith('STRING'))),
    '4 sub-second and negative durations: same on both, stored as DURATION': same('durations', forms) && both('durations', (o) => typed(o, 'DURATION')),
    '4 2D and 3D points (cartesian, WGS-84): same on both, stored as POINT': same('points', forms) && both('points', (o) => typed(o, 'POINT')),
    '5 UUID in a result: HTTP typed UUID, Bolt plain string': both('uuid', (o, t) => (t === 'http' ? o.storedUuid.wire.$type === 'UUID' : o.storedUuid.wire.js === 'string') && o.storedUuid.type === 'UUID NOT NULL'),
    '5 vector in a result: HTTP typed Vector, Bolt plain string': both('vector', (o, t) => (t === 'http' ? o.stored.wire.$type === 'Vector' : o.stored.wire.js === 'string')),
    '5 byte array: Bolt only, read-only (cannot be stored); HTTP cannot send one': results.bytes.bolt.ok.param.ok && results.bytes.bolt.ok.stored.error && results.bytes.http.ok.param.error && results.bytes.http.ok.param.error.status === 400,
    'ADR-0743: typed Integer/Float payloads must be strings': raw.http['integer as JSON number'].status === 400 && raw.http['float as JSON number'].status === 400,
    'ADR-0743: only NaN, Infinity, -Infinity as non-finite spellings': raw.http['float "inf"'].status === 400 && raw.http['float "1e999"'].status === 400,
    'driver: out-of-range BigInt is wrapped silently (needs the shared check)': raw.bolt['BigInt 2^63'].ok && raw.bolt['BigInt 2^63'].ok[0][0].value === '-9223372036854775808n',
    'driver: -0 round-trips': raw.bolt['Number -0'].ok && raw.bolt['Number -0'].ok[0][1].value === '-Infinity',
    'upstream: vector([9007199254740993], .., INT64) keeps the integer exactly': both('vector', (o) => o.int64.value.includes('9007199254740993')),
  };
}

// Compare the shared forms of the two transports.
function compare(results) {
  const diffs = [];
  const walk = (http, bolt, where) => {
    if (http && typeof http === 'object' && bolt && typeof bolt === 'object' && !('js' in http)) {
      for (const k of new Set([...Object.keys(http), ...Object.keys(bolt)])) {
        if (k === 'wire' || k === 'literalWire') continue;
        walk(http[k], bolt[k], `${where}.${k}`);
      }
    } else if (show(http) !== show(bolt)) {
      diffs.push({ where, http, bolt });
    }
  };
  for (const [check, per] of Object.entries(results)) walk(per.http, per.bolt, check);
  return diffs;
}

async function main() {
  fs.mkdirSync(workDir, { recursive: true });
  const targets = [['direct', 7574, 7787], ['embedded', 7575, 7788]];
  const evidence = { driver: require('neo4j-driver/package.json').version, node: process.version, targets: {} };
  for (const [name, httpPort, boltPort] of targets) {
    const target = await startTarget(name, httpPort, boltPort);
    const http = httpAdapter(httpPort);
    const bolt = boltAdapter(boltPort);
    try {
      const negotiated = await bolt.driver.getServerInfo();
      const results = await checks([http, bolt]);
      const raw = await rawChecks(http, bolt);
      const verdict = verdicts(results, raw);
      evidence.targets[name] = { bolt: { protocolVersion: negotiated.protocolVersion, agent: negotiated.agent }, verdicts: verdict, results, raw, differences: compare(results) };
      console.log(`${name}: Bolt ${negotiated.protocolVersion} (${negotiated.agent})`);
      for (const [k, v] of Object.entries(verdict)) console.log(`  ${v ? 'yes' : 'NO '}  ${k}`);
      console.log(`  shared-form differences between HTTP and Bolt: ${evidence.targets[name].differences.map((d) => d.where).join(', ')}`);
    } finally {
      await bolt.close();
      target.child.kill('SIGTERM');
    }
  }
  const out = path.join(__dirname, '..', 'evidence', 'results.json');
  fs.writeFileSync(out, JSON.stringify(evidence, null, 2) + '\n');
  console.log(`wrote ${out}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
