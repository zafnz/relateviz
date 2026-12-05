// Section 8: graph values, identity and virtual entities (G01–G04).
// G01, G02 and G04 only read; G03 writes and removes one :G03Probe node.
'use strict';

(function () {
  const P = window.phase0;
  const { check, assert, extractGraph, stringify } = P;
  const plain = (v) => JSON.parse(stringify(v));

  const G01_QUERIES = [
    ['nodes', 'MATCH (n) RETURN n'],
    ['triples', 'MATCH (a)-[r]->(b) RETURN a, r, b'],
    ['relationships', 'MATCH ()-[r]->() RETURN r'],
    ['path', "MATCH p=(a:Component {key:'a'})-[:CONNECTS_TO]->(b:Component {key:'b'})-[:LOCATED_AT]->(c) RETURN p"],
    ['collect', 'MATCH (n:Component) RETURN collect(n) AS nodes'],
    ['nested', "MATCH (n:Component {key:'a'}) RETURN {entity:n, values:[1, 'x', null]} AS result"],
    ['scalars', "RETURN 42 AS number, 'text' AS string, null AS missing"],
  ];

  async function g01(adapter) {
    const t = adapter.name;
    return check('G01', t, async () => {
      const per = {};
      const all = { nodes: new Map(), relationships: new Map() };
      for (const [name, statement] of G01_QUERIES) {
        const r = await adapter.run(statement);
        const g = extractGraph(r.rows);
        extractGraph(r.rows, all);
        per[name] = { fields: r.fields, rows: r.rows.length, nodes: g.nodes.size, relationships: g.relationships.size, missingEndpoints: g.missing.size };
      }
      assert(per.nodes.nodes === 6, 'MATCH (n) should give six nodes');
      assert(per.triples.nodes === 5 && per.triples.relationships === 6, 'triples: five connected nodes, six relationships');
      assert(per.relationships.nodes === 0 && per.relationships.missingEndpoints === 5, 'relationship-only result leaves five endpoints unresolved');
      assert(per.path.nodes === 3 && per.path.relationships === 3, 'path entities');
      assert(per.collect.nodes === 3 && per.nested.nodes === 1, 'entities inside lists and maps');
      assert(per.scalars.rows === 1 && stringify(per.scalars.fields) === '["number","string","missing"]', 'scalar result kept as a table');

      // Resolve missing endpoints of a relationship-only result by element ID,
      // without inventing nodes.
      const relOnly = extractGraph((await adapter.run('MATCH ()-[r]->() RETURN r')).rows);
      const resolved = await adapter.run('MATCH (n) WHERE elementId(n) IN $ids RETURN n', { ids: [...relOnly.missing] });
      extractGraph(resolved.rows, relOnly);
      assert(relOnly.missing.size === 0 && relOnly.nodes.size === 5, 'endpoint lookup resolves all five');

      assert(all.nodes.size === 6 && all.relationships.size === 6, `combined ${all.nodes.size}/${all.relationships.size}`);
      const rels = [...all.relationships.values()];
      const byKey = Object.fromEntries([...all.nodes.values()].map((n) => [n.properties.key, n.id]));
      const between = (s, e, type) => rels.filter((r) => r.start === byKey[s] && r.end === byKey[e] && r.type === type);
      assert(between('a', 'b', 'CONNECTS_TO').length === 2, 'two parallel a->b edges');
      assert(between('b', 'a', 'CONNECTS_TO').length === 1, 'reverse b->a edge');
      assert(between('a', 'a', 'CONNECTS_TO').length === 1, 'self-loop');
      const multi = [...all.nodes.values()].find((n) => n.labels.length === 2);
      const unlabelled = [...all.nodes.values()].find((n) => n.labels.length === 0);
      assert(multi && unlabelled, 'multi-label and unlabelled nodes kept');
      return { perQuery: per, combined: { nodes: all.nodes.size, relationships: all.relationships.size } };
    });
  }

  async function g02(adapter) {
    const t = adapter.name;
    return check('G02', t, async () => {
      const n = await adapter.run("MATCH (n {key:'a'}) RETURN n, elementId(n) AS eid, id(n) AS numericId");
      const r = await adapter.run("MATCH ()-[r:CONNECTS_TO {channel:'primary'}]->() RETURN r, elementId(r) AS eid, id(r) AS numericId");
      const [node, nodeEid, nodeNum] = n.rows[0];
      const [rel, relEid, relNum] = r.rows[0];
      assert(node.id === nodeEid, `node graph ID ${node.id} differs from elementId() ${nodeEid}`);
      assert(rel.id === relEid, `relationship graph ID ${rel.id} differs from elementId() ${relEid}`);
      const nodeAgain = await adapter.run('MATCH (n) WHERE elementId(n) = $eid RETURN n', { eid: nodeEid });
      const relAgain = await adapter.run('MATCH ()-[r]->() WHERE elementId(r) = $eid RETURN r', { eid: relEid });
      assert(nodeAgain.rows.length === 1 && nodeAgain.rows[0][0].properties.key === 'a', 'node lookup by element ID');
      assert(relAgain.rows.length === 1 && relAgain.rows[0][0].properties.channel === 'primary', 'relationship lookup by element ID');
      assert(rel.start === nodeEid, 'relationship start refers to node a');
      const end = await adapter.run('MATCH (n) WHERE elementId(n) = $eid RETURN n.key', { eid: rel.end });
      assert(end.rows[0][0] === 'b', 'relationship end refers to node b');
      const wrongKind = await adapter.run('MATCH (n) WHERE elementId(n) = $eid RETURN n', { eid: relEid });
      assert(wrongKind.rows.length === 0, 'a relationship element ID does not match a node');
      return plain({ node: { id: node.id, numericId: nodeNum }, relationship: { id: rel.id, numericId: relNum, start: rel.start, end: rel.end } });
    });
  }

  /** Element IDs to look up again after the store is reopened. */
  async function identitySnapshot(adapter) {
    const r = await adapter.run("MATCH (a {key:'a'})-[r:CONNECTS_TO {channel:'primary'}]->() RETURN elementId(a), elementId(r)");
    return { node: r.rows[0][0], relationship: r.rows[0][1] };
  }

  async function identityAfterReopen(adapter, snapshot) {
    return check('G02-reopen', adapter.name, async () => {
      const n = await adapter.run('MATCH (n) WHERE elementId(n) = $eid RETURN n.key', { eid: snapshot.node });
      const r = await adapter.run('MATCH ()-[r]->() WHERE elementId(r) = $eid RETURN r.channel', { eid: snapshot.relationship });
      assert(n.rows.length === 1 && n.rows[0][0] === 'a', 'node element ID still resolves after reopen');
      assert(r.rows.length === 1 && r.rows[0][0] === 'primary', 'relationship element ID still resolves after reopen');
      return snapshot;
    });
  }

  /** Delete a node and create another, to see whether the ID comes back. */
  async function idReuse(adapter) {
    return check('G02-reuse', adapter.name, async () => {
      const first = await adapter.run('CREATE (n:G02Reuse) RETURN elementId(n)');
      await adapter.run('MATCH (n:G02Reuse) DELETE n');
      const second = await adapter.run('CREATE (n:G02Reuse) RETURN elementId(n)');
      await adapter.run('MATCH (n:G02Reuse) DELETE n');
      return { first: first.rows[0][0], second: second.rows[0][0], reused: first.rows[0][0] === second.rows[0][0] };
    });
  }

  const TYPED_PROPERTIES = {
    largeInteger: 9007199254740993n,
    negative: -42n,
    decimal: 2.5,
    flag: true,
    text: 'grüße ✓',
    integers: [1n, 2n, 3n],
    strings: ['a', 'b'],
    day: { $type: 'Date', value: '2026-01-02' },
    local: { $type: 'LocalDateTime', value: '2026-01-02T03:04:05.123' },
    timestamp: { $type: 'OffsetDateTime', value: '2026-01-02T03:04:05Z' },
    zoned: { $type: 'ZonedDateTime', value: '2026-01-02T03:04:05+01:00[Europe/Stockholm]' },
    elapsed: { $type: 'Duration', months: 14n, days: 3n, seconds: 7200n, nanoseconds: 500000000n },
    position: { $type: 'Point', srid: 4326, x: 13.0, y: 55.6 },
    position3d: { $type: 'Point', srid: 9157, x: 1.0, y: 2.0, z: 3.0 },
    bytes: { $type: 'Bytes', base64: 'AAEC/w==' },
  };

  async function g03(adapter) {
    const t = adapter.name;
    const out = [];
    out.push(await check('G03-expressions', t, async () => {
      const r = await adapter.run("RETURN 9007199254740993 AS largeInteger, 2.5 AS decimal, true AS flag, date('2026-01-02') AS day, datetime('2026-01-02T03:04:05Z') AS timestamp, duration('P1DT2H') AS elapsed, point({longitude:13.0, latitude:55.6}) AS position, [1,2,3] AS items, {nested:['text',null]} AS structure");
      const row = Object.fromEntries(r.fields.map((f, i) => [f, r.rows[0][i]]));
      assert(row.largeInteger === 9007199254740993n, `large integer came back as ${row.largeInteger}`);
      return plain(row);
    }));
    out.push(await check('G03-stored', t, async () => {
      const r = await adapter.run("MATCH (a {key:'a'})-[r {channel:'primary'}]->() RETURN a.rank, a.active, r.weight");
      assert(r.rows[0][0] === 1n && r.rows[0][1] === true && r.rows[0][2] === 1.5, `stored values ${stringify(r.rows[0])}`);
      return plain(r.rows[0]);
    }));
    // One property at a time, so an unsupported type does not hide the others.
    // `native` binds each value directly as a parameter; `portable` uses the
    // shared write expression, which builds temporal values in Cypher.
    async function probe(write) {
      const perProperty = {};
      for (const [name, value] of Object.entries(TYPED_PROPERTIES)) {
        try {
          const { expression, parameters } = write(value);
          const r = await adapter.run('CREATE (n:G03Probe) SET n[$name] = ' + expression + ' RETURN n[$name] AS back, valueType(n[$name]) AS type', { name, ...parameters });
          const back = r.rows[0][0];
          perProperty[name] = { ok: stringify(back) === stringify(value), sent: plain(value), back: plain(back), storedType: r.rows[0][1] };
        } catch (error) {
          perProperty[name] = { ok: false, error: error.message, kind: error.kind };
        } finally {
          await adapter.run('MATCH (n:G03Probe) DELETE n').catch(() => {});
        }
      }
      return perProperty;
    }
    // Documented limits: the HTTP Query API folds typed temporal parameters to
    // ISO strings and rejects Base64; byte arrays cannot be stored as
    // properties on either transport.
    const TEMPORAL = ['day', 'local', 'timestamp', 'zoned', 'elapsed'];
    const documented = (name) => name === 'bytes' || (t === 'http' && TEMPORAL.includes(name));
    const native = await probe((value) => ({ expression: '$value', parameters: { value } }));
    out.push(await check('G03-roundtrip-native', t, async () => {
      const failed = Object.entries(native).filter(([k, v]) => !v.ok && !documented(k)).map(([k]) => k);
      assert(failed.length === 0, `not round-tripped and not a documented limit: ${failed.join(', ')}; evidence ${stringify(native)}`);
      return { documentedLimits: Object.fromEntries(Object.entries(native).filter(([, v]) => !v.ok)), roundTripped: Object.keys(native).filter((k) => native[k].ok) };
    }));
    const portable = await probe((value) => P.writeExpression('value', value));
    out.push(await check('G03-roundtrip-portable', t, async () => {
      const failed = Object.entries(portable).filter(([k, v]) => !v.ok && k !== 'bytes').map(([k]) => k);
      assert(failed.length === 0, `not round-tripped: ${failed.join(', ')}; evidence ${stringify(portable)}`);
      return { bytes: portable.bytes, roundTripped: Object.keys(portable).filter((k) => portable[k].ok) };
    }));
    // Bolt only: a byte array is usable inside one statement (documented).
    if (t === 'bolt') {
      out.push(await check('G03-bytes-statement', t, async () => {
        const r = await adapter.run('RETURN $b AS b, valueType($b) AS type', { b: TYPED_PROPERTIES.bytes });
        assert(stringify(r.rows[0][0]) === stringify(TYPED_PROPERTIES.bytes), `bytes came back as ${stringify(r.rows[0])}`);
        return plain(r.rows[0]);
      }));
    }
    out.push(await check('G03-nested-property', t, async () => {
      try {
        await adapter.run('CREATE (n:G03Probe) SET n.nested = $value RETURN n', { value: { inner: [1n] } });
        await adapter.run('MATCH (n:G03Probe) DELETE n');
        return { accepted: true };
      } catch (error) {
        return { accepted: false, kind: error.kind, message: error.message };
      }
    }));
    return out;
  }

  async function g04(adapter) {
    return check('G04', adapter.name, async () => {
      const persistent = extractGraph((await adapter.run('MATCH (n) OPTIONAL MATCH (n)-[r]->() RETURN n, r')).rows);
      const viz = await adapter.run('CALL db.schema.visualization()');
      const virtual = extractGraph(viz.rows);
      let typeGraph = null;
      try {
        typeGraph = extractGraph((await adapter.run('SHOW CURRENT GRAPH TYPE AS GRAPH')).rows);
      } catch (error) {
        typeGraph = { error: error.message };
      }
      const ids = (g) => (g && g.nodes ? [...g.nodes.keys(), ...g.relationships.keys()] : []);
      const persistentIds = new Set(ids(persistent));
      const overlap = [...ids(virtual), ...ids(typeGraph)].filter((id) => persistentIds.has(id));
      const lookup = [];
      for (const id of [...virtual.nodes.keys()].slice(0, 2)) {
        const r = await adapter.run('MATCH (n) WHERE elementId(n) = $id RETURN count(n)', { id });
        lookup.push({ id, persistentMatches: r.rows[0][0] });
      }
      return plain({
        virtualNodes: [...virtual.nodes.values()].map((n) => ({ id: n.id, labels: n.labels, properties: n.properties })),
        virtualRelationships: [...virtual.relationships.values()].map((r) => ({ id: r.id, type: r.type, start: r.start, end: r.end })),
        typeGraph: typeGraph.error ? typeGraph : { nodes: [...typeGraph.nodes.values()].slice(0, 5), relationships: [...typeGraph.relationships.values()].slice(0, 5) },
        overlapWithPersistentIds: overlap,
        virtualIdLookups: lookup,
      });
    });
  }

  async function values(adapter) {
    return [await g01(adapter), await g02(adapter), await idReuse(adapter), ...(await g03(adapter)), await g04(adapter)];
  }

  Object.assign(window.phase0.suites, { values, identitySnapshot, identityAfterReopen });
})();
