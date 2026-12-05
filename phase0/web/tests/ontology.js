// Section 10: ontology and graph type experiments (O01–O07) and the O02
// presentation-destination decision. Writes schema: run only against
// disposable copies of the fixture with the ontology preview enabled.
'use strict';

(function () {
  const { check, assert, rejects, stringify } = window.phase0;
  const plain = (v) => JSON.parse(stringify(v));

  /** Key-order-independent JSON text, for semantic comparison. */
  const canonical = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));

  async function fixture() {
    return (await fetch('../fixtures/ontology.json')).json();
  }

  async function getOntology(adapter, format = 'json') {
    const r = await adapter.run('CALL db.ontology.get($format) YIELD ontology RETURN ontology', { format });
    const value = r.rows[0][0];
    if (value === null || format !== 'json') return value;
    return typeof value === 'string' ? JSON.parse(value) : value;
  }

  const setOntology = (adapter, document) => adapter.run('CALL db.ontology.set($document)', { document: typeof document === 'string' ? document : JSON.stringify(document) });

  /** Graph type, constraints, indexes and counts, for before/after comparison. */
  async function schemaState(adapter) {
    const text = async (statement) => plain((await adapter.run(statement)).rows);
    return {
      graphType: await text('SHOW CURRENT GRAPH TYPE'),
      constraints: await text('SHOW CONSTRAINTS YIELD name, type, labelsOrTypes, properties RETURN name, type, labelsOrTypes, properties ORDER BY name'),
      indexes: await text('SHOW INDEXES YIELD name, type, labelsOrTypes, properties RETURN name, type, labelsOrTypes, properties ORDER BY name'),
      counts: await text('MATCH (n) WITH count(n) AS nodes OPTIONAL MATCH ()-[r]->() RETURN nodes, count(r) AS relationships'),
    };
  }

  /** Differences between two stored documents, as dotted paths. */
  function diffPaths(a, b, path = '') {
    if (canonical(a) === canonical(b)) return [];
    if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
      return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => diffPaths(a[k], b[k], path ? `${path}.${k}` : k));
    }
    return [{ path: path || '(root)', sent: a, stored: b }];
  }

  // `db.ontology.set` stores the codec's canonical form (documented): the
  // `label` shorthand becomes `labels.identifier`, and property `key`,
  // `unique` and `must_exist` flags become named entries under `constraints`.
  // Any other difference is a real change.
  const SHORTHAND = [
    (d) => /\.label$/.test(d.path) && d.stored === undefined,
    (d) => /\.labels$/.test(d.path) && d.sent === undefined,
    (d) => /\.properties\.[^.]+\.(key|unique|must_exist)$/.test(d.path) && d.stored === undefined,
    (d) => /\.constraints$/.test(d.path) && d.sent === undefined,
  ];
  const unexplained = (differences) => differences.filter((d) => !SHORTHAND.some((rule) => rule(d)));

  /** O01 and O02: storage of presentation metadata. Expects no stored ontology. */
  async function metadata(adapter) {
    const t = adapter.name;
    const out = [];
    const doc = await fixture();
    out.push(await check('O01-absent', t, async () => {
      const stored = await getOntology(adapter);
      assert(stored === null, `expected no ontology, got ${stringify(stored)}`);
      return { stored };
    }));
    out.push(await check('O01-roundtrip', t, async () => {
      await setOntology(adapter, doc);
      const stored = await getOntology(adapter);
      const differences = diffPaths(doc, stored);
      const custom = stored.nodes && stored.nodes.component && stored.nodes.component.extensions && stored.nodes.component.extensions.custom;
      assert(custom && canonical(custom.other_tool) === canonical(doc.nodes.component.extensions.custom.other_tool), 'other_tool metadata lost');
      assert(unexplained(differences).length === 0, `stored document differs beyond canonical form: ${stringify(unexplained(differences))}`);
      // Writing the canonical form back must change nothing.
      await setOntology(adapter, stored);
      const again = await getOntology(adapter);
      assert(diffPaths(stored, again).length === 0, `canonical form not stable: ${stringify(diffPaths(stored, again))}`);
      return { canonicalisation: differences.map((d) => d.path), stored };
    }));
    out.push(await check('O01-yaml', t, async () => {
      const yaml = await getOntology(adapter, 'yaml');
      assert(typeof yaml === 'string' && yaml.includes('relateviz'), 'YAML rendering carries the extension');
      return { yamlPrefix: yaml.slice(0, 200) };
    }));
    out.push(await check('O02-style-update', t, async () => {
      const before = await schemaState(adapter);
      const current = await getOntology(adapter);
      current.nodes.component.extensions.custom.relateviz.colour = '#C04080';
      await setOntology(adapter, current);
      const after = await getOntology(adapter);
      const afterState = await schemaState(adapter);
      const differences = diffPaths(current, after);
      assert(after.nodes.component.extensions.custom.relateviz.colour === '#C04080', 'colour not saved');
      assert(differences.length === 0, `other fields changed: ${stringify(differences)}`);
      assert(canonical(before) === canonical(afterState), 'graph type, constraints, indexes or counts changed');
      return { schemaUnchanged: true, graphType: afterState.graphType };
    }));
    out.push(await check('O02-yaml-origin', t, async () => {
      const yaml = await getOntology(adapter, 'yaml');
      const before = await getOntology(adapter);
      await setOntology(adapter, yaml);
      const after = await getOntology(adapter);
      assert(canonical(before) === canonical(after), 'YAML resubmission changed the document');
      return { preserved: true };
    }));
    out.push(await check('O02-metadata-only', t, async () => {
      const minimal = { schema: doc.schema, id: 'presentation-only', version: '1', extensions: { custom: { relateviz: { formatVersion: 1, nodes: [] } } } };
      const result = await setOntology(adapter, minimal).then(() => ({ accepted: true }), (e) => ({ accepted: false, kind: e.kind, message: e.message }));
      const stored = result.accepted ? await getOntology(adapter) : null;
      // Restore the fixture for any later step.
      await setOntology(adapter, doc);
      return plain({ ...result, stored });
    }));
    out.push(await check('O02-decisions', t, async () => decisionTable()));
    return out;
  }

  /**
   * O02: where a presentation change is saved. Returns the destination to use
   * without asking, or the list of destinations to offer. Never creates
   * configuration by itself.
   */
  function chooseDestination(s) {
    if (s.explicitSidecar) return { use: 'sidecar' };
    if (s.discoveredSidecar) return { use: 'sidecar' };
    const offer = [];
    if (s.nativeFiles) offer.push('sidecar');
    if (s.ontologySupported && s.writable) offer.push('ontology');
    offer.push('memory');
    if (s.ontologyHasRelateViz && s.writable) return { use: 'ontology' };
    if (s.ontologyHasRelateViz && !s.writable) return { ask: offer.filter((d) => d !== 'ontology') };
    return { ask: offer, preserveExistingOntology: !!s.ontologyExists };
  }

  function decisionTable() {
    const base = { nativeFiles: true, ontologySupported: true, writable: true };
    const cases = [
      ['explicit --ui-format', { ...base, explicitSidecar: true, ontologyHasRelateViz: true }, { use: 'sidecar' }],
      ['discovered sidecar', { ...base, discoveredSidecar: true, ontologyHasRelateViz: true }, { use: 'sidecar' }],
      ['ontology has RelateViz config, writable', { ...base, ontologyExists: true, ontologyHasRelateViz: true }, { use: 'ontology' }],
      ['ontology without RelateViz config', { ...base, ontologyExists: true }, { ask: ['sidecar', 'ontology', 'memory'], preserveExistingOntology: true }],
      ['nothing exists', base, { ask: ['sidecar', 'ontology', 'memory'], preserveExistingOntology: false }],
      ['ontology config, read-only database', { ...base, writable: false, ontologyExists: true, ontologyHasRelateViz: true }, { ask: ['sidecar', 'memory'] }],
      ['direct remote, no native files', { ...base, nativeFiles: false }, { ask: ['ontology', 'memory'], preserveExistingOntology: false }],
    ];
    const results = cases.map(([name, state, expected]) => ({ name, got: chooseDestination(state), ok: canonical(chooseDestination(state)) === canonical(expected) }));
    // Memory or cancel is a user choice after { ask }: nothing is written.
    assert(results.every((r) => r.ok), `decision mismatch: ${stringify(results.filter((r) => !r.ok))}`);
    return results;
  }

  /** O03, O04 and O07 in sequence on one fresh fixture with no ontology. */
  async function lifecycle(adapter) {
    const t = adapter.name;
    const out = [];
    const doc = await fixture();
    let applied;
    out.push(await check('O03', t, async () => {
      await setOntology(adapter, doc);
      const before = await schemaState(adapter);
      const beforeGraph = plain((await adapter.run('SHOW CURRENT GRAPH TYPE AS GRAPH')).rows);
      const result = await adapter.run('CALL db.ontology.apply()');
      applied = await schemaState(adapter);
      const appliedGraph = plain((await adapter.run('SHOW CURRENT GRAPH TYPE AS GRAPH')).rows);
      const rejected = await rejects(adapter.run("CREATE (n:Component {key:'zz'}) RETURN n"), 'Component without name accepted');
      const undeclared = await adapter.run('CREATE (n:Undeclared {x: 1}) RETURN elementId(n)').then((r) => ({ accepted: true }), (e) => ({ accepted: false, message: e.message }));
      await adapter.run('MATCH (n:Undeclared) DELETE n').catch(() => {});
      const stored = await getOntology(adapter);
      return plain({
        applyResult: { fields: result.fields, rows: result.rows },
        before, after: applied, beforeGraph, appliedGraph,
        missingNameRejected: { kind: rejected.kind, message: rejected.message },
        undeclaredLabel: undeclared,
        metadataAfterApply: diffPaths(doc, stored),
      });
    }));
    out.push(await check('O04-incompatible', t, async () => {
      const proposed = JSON.parse(JSON.stringify(doc));
      proposed.nodes.component.properties.serial = { type: 'STRING', must_exist: true };
      const counts = (await schemaState(adapter)).counts;
      const setResult = await setOntology(adapter, proposed).then(() => 'stored', (e) => `set failed: ${e.message}`);
      const storedAfterSet = await getOntology(adapter);
      const applyError = await rejects(adapter.run('CALL db.ontology.apply()'), 'apply of an incompatible ontology succeeded');
      const after = await schemaState(adapter);
      const storedNow = await getOntology(adapter);
      assert(canonical(after.graphType) === canonical(applied.graphType), 'enforced graph type changed after failed apply');
      assert(canonical(after.counts) === canonical(counts), 'data changed');
      return plain({
        setResult,
        storedDocumentIsProposal: canonical(storedNow) === canonical(storedAfterSet) && !!storedNow.nodes.component.properties.serial,
        applyError: { kind: applyError.kind, message: applyError.message, details: applyError.details },
        graphTypeUnchanged: true,
      });
    }));
    out.push(await check('O04-invalid', t, async () => {
      const e = await rejects(setOntology(adapter, { schema: doc.schema, id: 'bad', version: '1', nodes: { broken: { label: 42 } } }), 'invalid document accepted');
      const procedures = await adapter.run("SHOW PROCEDURES YIELD name WHERE name STARTS WITH 'db.ontology' RETURN collect(name)");
      return { kind: e.kind, message: e.message, details: e.details, ontologyProcedures: procedures.rows[0][0] };
    }));
    out.push(await check('O07', t, async () => {
      await setOntology(adapter, doc);
      const before = await schemaState(adapter);
      await adapter.run('CALL db.ontology.drop()');
      const stored = await getOntology(adapter);
      const after = await schemaState(adapter);
      assert(stored === null, 'document still stored after drop');
      assert(canonical(before.graphType) === canonical(after.graphType), 'drop changed the enforced graph type');
      assert(canonical(before.counts) === canonical(after.counts), 'drop changed data');
      // Replace without apply: the stored document changes, enforcement does not.
      const replacement = JSON.parse(JSON.stringify(doc));
      delete replacement.nodes.component.properties.name.must_exist;
      await setOntology(adapter, replacement);
      const afterReplace = await schemaState(adapter);
      const stillEnforced = await adapter.run("CREATE (n:Component {key:'zz'}) RETURN n").then(() => false, () => true);
      await adapter.run("MATCH (n:Component {key:'zz'}) DELETE n").catch(() => {});
      assert(canonical(afterReplace.graphType) === canonical(after.graphType) && stillEnforced, 'replacing the document changed enforcement');
      return plain({ graphTypeAfterDrop: after.graphType, constraintsAfterDrop: after.constraints, nameStillRequired: stillEnforced });
    }));
    return out;
  }

  /** O05 and O06 on a fresh fixture. */
  async function graphTypes(adapter) {
    const t = adapter.name;
    const out = [];
    const step = async (statement) => {
      const outcome = await adapter.run(statement).then((r) => ({ ok: true }), (e) => ({ ok: false, kind: e.kind, message: e.message }));
      return { statement, ...outcome, state: await schemaState(adapter) };
    };
    out.push(await check('O05', t, async () => {
      const ontologyBefore = await getOntology(adapter).catch((e) => ({ unavailable: e.message }));
      const steps = [];
      for (const s of [
        'ALTER CURRENT GRAPH TYPE SET { (:Component => {key :: STRING NOT NULL}) }',
        'ALTER CURRENT GRAPH TYPE ADD { (:Temporary => {name :: STRING}) }',
        'ALTER CURRENT GRAPH TYPE ALTER { (:Temporary => {name :: STRING, rank :: INTEGER}) }',
        'ALTER CURRENT GRAPH TYPE DROP { (:Temporary =>) }',
        // A node element type needs a property set; relationship endpoints
        // refer to node element types that already exist.
        'ALTER CURRENT GRAPH TYPE ADD { (:Location =>) }',
        'ALTER CURRENT GRAPH TYPE ADD { (:Location => {key :: STRING}) }',
        'ALTER CURRENT GRAPH TYPE ADD { (:Component =>)-[:LOCATED_AT => {mode :: STRING}]->(:Location =>) }',
        'ALTER CURRENT GRAPH TYPE DROP { ()-[:LOCATED_AT =>]->() }',
        'ALTER CURRENT GRAPH TYPE ALTER { (:Location => {key :: STRING, serial :: STRING NOT NULL}) }',
      ]) steps.push(await step(s));
      const typeGraph = plain((await adapter.run('SHOW CURRENT GRAPH TYPE AS GRAPH')).rows);
      const ontologyAfter = await getOntology(adapter).catch((e) => ({ unavailable: e.message }));
      assert(steps.slice(0, 4).every((x) => x.ok), 'node element type SET/ADD/ALTER/DROP failed');
      assert(steps[5].ok && steps[6].ok && steps[7].ok, 'relationship element type ADD/DROP failed');
      assert(!steps[8].ok && /requires properties/.test(steps[8].message), 'incompatible change against existing data was not refused by validation');
      return plain({ steps: steps.map((s) => ({ statement: s.statement, ok: s.ok, message: s.message, graphType: s.state.graphType, constraints: s.state.constraints })), typeGraph, ontologyUnchangedByAlter: canonical(ontologyBefore) === canonical(ontologyAfter) });
    }));
    out.push(await check('O06', t, async () => {
      await adapter.run('CREATE INDEX phase0_extra_index FOR (n:Component) ON (n.name)');
      await adapter.run('CREATE CONSTRAINT phase0_extra_constraint FOR (n:Location) REQUIRE n.key IS UNIQUE');
      const indexes = await adapter.run('SHOW INDEXES YIELD *');
      const constraints = await adapter.run('SHOW CONSTRAINTS YIELD *');
      const rowsOf = (r, name) => r.rows.map((row) => Object.fromEntries(r.fields.map((f, i) => [f, row[i]]))).filter((x) => x.name === name);
      const index = rowsOf(indexes, 'phase0_extra_index')[0];
      const constraint = rowsOf(constraints, 'phase0_extra_constraint')[0];
      await adapter.run('DROP INDEX phase0_extra_index');
      await adapter.run('DROP CONSTRAINT phase0_extra_constraint');
      const left = await schemaState(adapter);
      assert(index && constraint, 'created objects not listed');
      assert(!left.indexes.some((r) => r[0] === 'phase0_extra_index') && !left.constraints.some((r) => r[0] === 'phase0_extra_constraint'), 'drop did not remove them');
      return plain({ index, constraint, indexTypes: [...new Set(indexes.rows.map((r) => r[indexes.fields.indexOf('type')]))], constraintTypes: [...new Set(constraints.rows.map((r) => r[constraints.fields.indexOf('type')]))] });
    }));
    return out;
  }

  /** O01 persistence: the stored document after the store was reopened. */
  async function afterReopen(adapter) {
    return check('O01-reopen', adapter.name, async () => {
      const doc = await fixture();
      const stored = await getOntology(adapter);
      const differences = stored ? diffPaths(doc, stored) : [];
      assert(stored && unexplained(differences).length === 0, `after reopen: ${stringify(unexplained(differences))}`);
      return { canonicalisation: differences.map((d) => d.path) };
    });
  }

  Object.assign(window.phase0.suites, { ontologyMetadata: metadata, ontologyLifecycle: lifecycle, graphTypes, ontologyAfterReopen: afterReopen });
  Object.assign(window.phase0, { chooseDestination });
})();
