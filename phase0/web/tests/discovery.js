// Section 7: schema and metadata discovery (D01–D13). Run against the
// unmodified baseline fixture, or with { empty: true } against an empty store.
'use strict';

(function () {
  const { check, assert, sameSet, stringify } = window.phase0;

  const column = (r, name) => r.rows.map((row) => row[r.fields.indexOf(name)]);
  const sample = (r, n = 20) => ({ fields: r.fields, rows: r.rows.slice(0, n), rowCount: r.rows.length });
  const plain = (v) => JSON.parse(stringify(v));

  async function discovery(adapter, { empty = false } = {}) {
    const t = adapter.name;
    const out = [];
    const run = (statement, params) => adapter.run(statement, params);

    out.push(await check('D01', t, async () => {
      const r = await run('CALL db.labels()');
      const labels = column(r, 'label');
      assert(sameSet(labels, empty ? [] : ['Component', 'Featured', 'Location']), `labels ${labels}`);
      return sample(r);
    }));
    out.push(await check('D02', t, async () => {
      const r = await run('CALL db.relationshipTypes()');
      const types = column(r, 'relationshipType');
      assert(sameSet(types, empty ? [] : ['CONNECTS_TO', 'LOCATED_AT', 'LINKED_TO']), `types ${types}`);
      return sample(r);
    }));
    out.push(await check('D03', t, async () => {
      const r = await run('CALL db.propertyKeys()');
      const keys = column(r, 'propertyKey');
      if (!empty) {
        for (const k of ['key', 'name', 'rank', 'active', 'channel', 'weight', 'mode']) assert(keys.includes(k), `missing key ${k}`);
      }
      return sample(r, 30);
    }));
    out.push(await check('D04', t, async () => {
      const r = await run('CALL db.schema.nodeTypeProperties()');
      if (!empty) {
        const rows = r.rows.map((row) => Object.fromEntries(r.fields.map((f, i) => [f, row[i]])));
        const find = (labels, prop) => rows.find((x) => sameSet(x.nodeLabels || [], labels) && x.propertyName === prop);
        const rank = find(['Component'], 'rank');
        assert(rank && rank.mandatory === false, `rank on [Component] should be optional: ${stringify(rank)}`);
        assert(find(['Component', 'Featured'], 'active'), 'no row for active on [Component, Featured]');
        assert(rows.some((x) => (x.nodeLabels || []).length === 0), 'no row for the unlabelled node');
      }
      return sample(r, 40);
    }));
    out.push(await check('D05', t, async () => {
      const r = await run('CALL db.schema.relTypeProperties()');
      if (!empty) {
        const rows = r.rows.map((row) => Object.fromEntries(r.fields.map((f, i) => [f, row[i]])));
        const weight = rows.find((x) => String(x.relType).includes('CONNECTS_TO') && x.propertyName === 'weight');
        assert(weight && weight.mandatory === false, `weight should be optional: ${stringify(weight)}`);
      }
      return sample(r, 40);
    }));
    out.push(await check('D06', t, async () => {
      let r;
      let form = 'db.schema.visualization(false)';
      try {
        r = await run('CALL db.schema.visualization(false)');
      } catch (error) {
        form = 'db.schema.visualization()';
        r = await run('CALL db.schema.visualization()');
      }
      const rels = (r.rows[0] && r.rows[0][r.fields.indexOf('relationships')]) || [];
      const types = rels.map((x) => x.type);
      if (!empty) for (const ty of ['CONNECTS_TO', 'LOCATED_AT', 'LINKED_TO']) assert(types.includes(ty), `missing ${ty} in ${types}`);
      return { form, ...sample(r) };
    }));
    out.push(await check('D07', t, async () => sample(await run('SHOW CURRENT GRAPH TYPE'))));
    out.push(await check('D08', t, async () => sample(await run('SHOW CURRENT GRAPH TYPE AS GRAPH'))));
    out.push(await check('D09', t, async () => {
      const r = await run('SHOW INDEXES YIELD *');
      if (!empty) assert(column(r, 'name').includes('phase0_location_name'), 'phase0_location_name missing');
      return sample(r);
    }));
    out.push(await check('D10', t, async () => {
      const r = await run('SHOW CONSTRAINTS YIELD *');
      if (!empty) assert(column(r, 'name').includes('phase0_component_key'), 'phase0_component_key missing');
      return sample(r);
    }));
    out.push(await check('D11', t, async () => {
      try {
        const r = await run("CALL db.ontology.get('json') YIELD ontology RETURN ontology");
        return { state: r.rows[0][0] === null ? 'absent' : 'present', ...sample(r) };
      } catch (error) {
        // A disabled preview is a capability answer, not a harness failure.
        return { state: 'unavailable', kind: error.kind, message: error.message, details: error.details };
      }
    }));
    out.push(await check('D12', t, async () => {
      const r = await run('MATCH (n) RETURN labels(n) AS labels, count(*) AS count');
      const total = r.rows.reduce((sum, row) => sum + row[1], 0n);
      assert(total === (empty ? 0n : 6n), `total ${total}`);
      if (!empty) assert(r.rows.some((row) => row[0].length === 0), 'empty label set not retained');
      return plain(sample(r));
    }));
    out.push(await check('D13', t, async () => {
      const r = await run('MATCH (a)-[r]->(b) RETURN labels(a) AS source, type(r) AS relationship, labels(b) AS target, count(*) AS count');
      const total = r.rows.reduce((sum, row) => sum + row[3], 0n);
      assert(total === (empty ? 0n : 6n), `total ${total}`);
      return plain(sample(r));
    }));
    out.push(await check('D-labelcounts', t, async () => {
      const r = await run('MATCH (n) UNWIND labels(n) AS label RETURN label, count(*) AS count ORDER BY label');
      const unlabelled = await run('MATCH (n) WHERE size(labels(n)) = 0 RETURN count(*) AS count');
      if (!empty) {
        const counts = Object.fromEntries(r.rows.map(([l, c]) => [l, c]));
        assert(counts.Component === 3n && counts.Featured === 1n && counts.Location === 2n, `counts ${stringify(counts)}`);
        assert(unlabelled.rows[0][0] === 1n, 'unlabelled count');
      }
      return plain({ perLabel: r.rows, unlabelled: unlabelled.rows[0][0] });
    }));
    return out;
  }

  window.phase0.suites.discovery = discovery;
})();
