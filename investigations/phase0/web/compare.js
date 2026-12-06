// T03: the same read-only statements through both transports must produce
// the same shared representation. Rows are compared as a multiset because
// none of these statements orders its rows.
'use strict';

(function () {
  const { stringify } = window.phase0;

  const CASES = [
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
    { id: 'D-labels', statement: 'CALL db.labels()' },
    { id: 'D-nodeTypeProperties', statement: 'CALL db.schema.nodeTypeProperties()' },
    { id: 'D-relTypeProperties', statement: 'CALL db.schema.relTypeProperties()' },
    { id: 'D-indexes', statement: 'SHOW INDEXES YIELD name, type, entityType, labelsOrTypes, properties, state ORDER BY name' },
    { id: 'D-constraints', statement: 'SHOW CONSTRAINTS YIELD *' },
    { id: 'D-graphType', statement: 'SHOW CURRENT GRAPH TYPE' },
  ];

  const sortedRows = (rows) => rows.map((row) => stringify(row)).sort();

  function diffRows(a, b) {
    if (a.error || b.error) return ['error on one or both transports'];
    const out = [];
    const [ra, rb] = [sortedRows(a.rows), sortedRows(b.rows)];
    if (stringify(a.fields) !== stringify(b.fields)) out.push({ fields: { http: a.fields, bolt: b.fields } });
    if (ra.length !== rb.length) out.push(`row count http=${ra.length} bolt=${rb.length}`);
    for (let i = 0; i < Math.min(ra.length, rb.length) && out.length < 10; i++) {
      const [x, y] = [JSON.parse(ra[i]), JSON.parse(rb[i])];
      x.forEach((cell, j) => {
        if (stringify(cell) !== stringify(y[j])) out.push({ row: i, column: a.fields[j], http: cell, bolt: y[j] });
      });
    }
    return out;
  }

  async function compareTransports(http, bolt) {
    const results = [];
    try {
      for (const c of CASES) {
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
        results.push({
          id: `T03 ${c.id}`, transport: 'http+bolt', status: same ? 'PASS' : 'FAIL',
          evidence: same ? { fields: a.fields, rowCount: a.rows.length } : JSON.parse(stringify({ differences: diffRows(a, b), http: a, bolt: b })),
        });
      }
    } finally {
      await http.close();
      await bolt.close();
    }
    return results;
  }

  window.phase0.compareTransports = compareTransports;
})();
