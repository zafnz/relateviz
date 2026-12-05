// Section 4 T04 and section 9 graph editing (M01–M12). Writes: run only
// against a disposable copy of the fixture. Entities are addressed by element
// ID (the G02 strategy), never by the fixture's key property, except to find
// the IDs in the first place.
'use strict';

(function () {
  const { check, assert, rejects, stringify } = window.phase0;
  const plain = (v) => JSON.parse(stringify(v));

  async function ids(adapter) {
    const r = await adapter.run("MATCH (n) WHERE n.key IN ['a','b','c','d','e'] RETURN n.key, elementId(n)");
    return Object.fromEntries(r.rows);
  }

  const count = async (adapter, statement, params) => (await adapter.run(statement, params)).rows[0][0];

  /** T04: explicit transactions and error classes. `make(overrides)` builds
   * another adapter of the same transport with changed settings. */
  async function transactions(adapter, make) {
    const t = adapter.name;
    const out = [];
    out.push(await check('T04-commit', t, async () => {
      const tx = await adapter.begin();
      await tx.run('CREATE (n:T04 {via: $via})', { via: t });
      const inside = (await tx.run('MATCH (n:T04) RETURN count(n)')).rows[0][0];
      const outsideBefore = await count(adapter, 'MATCH (n:T04) RETURN count(n)');
      await tx.commit();
      const after = await count(adapter, 'MATCH (n:T04) RETURN count(n)');
      await adapter.run('MATCH (n:T04) DELETE n');
      assert(inside === 1n && outsideBefore === 0n && after === 1n, `inside ${inside}, outside before commit ${outsideBefore}, after ${after}`);
      return plain({ inside, outsideBefore, after });
    }));
    out.push(await check('T04-rollback', t, async () => {
      const tx = await adapter.begin();
      await tx.run('CREATE (n:T04 {via: $via})', { via: t });
      const inside = (await tx.run('MATCH (n:T04) RETURN count(n)')).rows[0][0];
      await tx.rollback();
      const after = await count(adapter, 'MATCH (n:T04) RETURN count(n)');
      assert(inside === 1n && after === 0n, `inside ${inside}, after rollback ${after}`);
      return plain({ inside, after });
    }));
    const failure = async (id, promise, expectKind) => check(id, t, async () => {
      const e = await rejects(promise, 'expected a failure');
      assert(e.kind === expectKind, `kind ${e.kind}, expected ${expectKind}: ${e.message}`);
      return { kind: e.kind, message: e.message, details: e.details };
    });
    const wrong = make({ password: 'wrong-password' });
    out.push(await failure('T04-bad-credentials', wrong.run('RETURN 1'), 'auth'));
    await wrong.close();
    const unreachable = make({ url: t === 'bolt' ? 'bolt://127.0.0.1:9' : 'http://127.0.0.1:9' });
    out.push(await failure('T04-unreachable', unreachable.run('RETURN 1'), 'transport'));
    await unreachable.close();
    out.push(await failure('T04-invalid-cypher', adapter.run('RETRUN 1'), 'database'));
    out.push(await failure('T04-constraint', adapter.run("CREATE (:Component {key:'a', name:'Duplicate'})"), 'database'));
    out.push(await check('T04-empty-result', t, async () => {
      const r = await adapter.run('MATCH (n:NoSuchLabel) RETURN n');
      assert(r.rows.length === 0 && r.fields[0] === 'n', 'an empty result is not an error and keeps its fields');
      return { fields: r.fields, rows: r.rows.length };
    }));
    return out;
  }

  async function mutations(adapter) {
    const t = adapter.name;
    const out = [];
    const id = await ids(adapter);
    let tempId;
    let linkId;

    out.push(await check('M01', t, async () => {
      const r = await adapter.run('CREATE (n:Temporary) SET n += $props RETURN n', { props: { name: 'temp', temporary: true, size: 3n } });
      const n = r.rows[0][0];
      tempId = n.id;
      const again = await adapter.run('MATCH (n) WHERE elementId(n) = $eid RETURN n', { eid: tempId });
      assert(again.rows[0][0].properties.name === 'temp' && stringify(n.labels) === '["Temporary"]', 'created node readable');
      return plain({ node: n, counters: r.counters });
    }));
    out.push(await check('M02', t, async () => {
      const r = await adapter.run('MATCH (a),(b) WHERE elementId(a)=$a AND elementId(b)=$b CREATE (a)-[r:TEST_LINK]->(b) SET r += $props RETURN r',
        { a: tempId, b: id.c, props: { note: 'link', temporary: true } });
      const rel = r.rows[0][0];
      linkId = rel.id;
      assert(rel.start === tempId && rel.end === id.c && rel.type === 'TEST_LINK', 'endpoints and direction');
      return plain(rel);
    }));
    out.push(await check('M03', t, async () => {
      const n = (await adapter.run('MATCH (n) WHERE elementId(n)=$eid SET n += $props RETURN n', { eid: tempId, props: { name: 'renamed', extra: 1.5 } })).rows[0][0];
      const r = (await adapter.run('MATCH ()-[r]->() WHERE elementId(r)=$eid SET r += $props RETURN r', { eid: linkId, props: { note: 'changed' } })).rows[0][0];
      assert(n.properties.name === 'renamed' && n.properties.size === 3n && n.properties.extra === 1.5, 'node properties');
      assert(r.properties.note === 'changed' && r.properties.temporary === true, 'relationship properties');
      return plain({ node: n.properties, relationship: r.properties });
    }));
    out.push(await check('M04', t, async () => {
      const n = (await adapter.run('MATCH (n) WHERE elementId(n)=$eid REMOVE n.temporary RETURN n', { eid: tempId })).rows[0][0];
      const r = (await adapter.run('MATCH ()-[r]->() WHERE elementId(r)=$eid REMOVE r.temporary RETURN r', { eid: linkId })).rows[0][0];
      assert(!('temporary' in n.properties) && n.properties.name === 'renamed', 'node property removed, others kept');
      assert(!('temporary' in r.properties) && r.properties.note === 'changed', 'relationship property removed, others kept');
      return plain({ node: n.properties, relationship: r.properties });
    }));
    out.push(await check('M05', t, async () => {
      const added = (await adapter.run('MATCH (n) WHERE elementId(n)=$eid SET n:Extra RETURN n', { eid: tempId })).rows[0][0];
      const removed = (await adapter.run('MATCH (n) WHERE elementId(n)=$eid REMOVE n:Extra RETURN n', { eid: tempId })).rows[0][0];
      assert(added.labels.includes('Extra') && !removed.labels.includes('Extra') && removed.id === tempId, 'labels changed in place');
      // User-chosen identifiers: documented dynamic syntax first, then quoting.
      const odd = 'Odd`Label Name';
      const dynamic = await adapter.run('MATCH (n) WHERE elementId(n)=$eid SET n:$($label) RETURN labels(n)', { eid: tempId, label: odd })
        .then((r) => ({ ok: true, labels: r.rows[0][0] }), (e) => ({ ok: false, message: e.message }));
      if (dynamic.ok) await adapter.run('MATCH (n) WHERE elementId(n)=$eid REMOVE n:$($label)', { eid: tempId, label: odd });
      const quoted = '`' + odd.replaceAll('`', '``') + '`';
      const viaQuoting = await adapter.run(`MATCH (n) WHERE elementId(n)=$eid SET n:${quoted} RETURN labels(n)`, { eid: tempId })
        .then((r) => ({ ok: true, labels: r.rows[0][0] }), (e) => ({ ok: false, message: e.message }));
      await adapter.run(`MATCH (n) WHERE elementId(n)=$eid REMOVE n:${quoted}`, { eid: tempId }).catch(() => {});
      const dynamicType = await adapter.run('MATCH (a),(b) WHERE elementId(a)=$a AND elementId(b)=$b CREATE (a)-[r:$($type)]->(b) RETURN type(r)', { a: tempId, b: id.d, type: 'DYN TYPE' })
        .then((r) => ({ ok: true, type: r.rows[0][0] }), (e) => ({ ok: false, message: e.message }));
      await adapter.run('MATCH (n)-[r]->() WHERE elementId(n)=$eid AND type(r) = $type DELETE r', { eid: tempId, type: 'DYN TYPE' }).catch(() => {});
      const dynamicKey = await adapter.run('MATCH (n) WHERE elementId(n)=$eid SET n[$key] = 1 RETURN n[$key]', { eid: tempId, key: 'odd key`' })
        .then((r) => ({ ok: true, value: r.rows[0][0] }), (e) => ({ ok: false, message: e.message }));
      return plain({ dynamicLabel: dynamic, quotedLabel: viaQuoting, dynamicType, dynamicKey });
    }));
    out.push(await check('M06', t, async () => {
      const r = await adapter.run('MATCH ()-[r]->() WHERE elementId(r)=$eid DELETE r', { eid: linkId });
      const left = await count(adapter, 'MATCH ()-[r]->() WHERE elementId(r)=$eid RETURN count(r)', { eid: linkId });
      const endpoints = await count(adapter, 'MATCH (n) WHERE elementId(n) IN $ids RETURN count(n)', { ids: [tempId, id.c] });
      assert(left === 0n && endpoints === 2n, 'edge gone, endpoints remain');
      return plain(r.counters);
    }));
    out.push(await check('M07', t, async () => {
      await adapter.run('MATCH (a),(b) WHERE elementId(a)=$a AND elementId(b)=$b CREATE (a)-[:TEST_LINK]->(b)', { a: tempId, b: id.c });
      const refused = await adapter.run('MATCH (n) WHERE elementId(n)=$eid DELETE n', { eid: tempId })
        .then(() => null, (e) => ({ kind: e.kind, message: e.message, details: e.details }));
      assert(refused, 'plain DELETE of a node with relationships must be refused');
      const still = await count(adapter, 'MATCH (n) WHERE elementId(n)=$eid RETURN count(n)', { eid: tempId });
      const detached = await adapter.run('MATCH (n) WHERE elementId(n)=$eid DETACH DELETE n', { eid: tempId });
      const gone = await count(adapter, 'MATCH (n) WHERE elementId(n)=$eid RETURN count(n)', { eid: tempId });
      const bare = (await adapter.run('CREATE (n:Temporary) RETURN elementId(n)')).rows[0][0];
      await adapter.run('MATCH (n) WHERE elementId(n)=$eid DELETE n', { eid: bare });
      assert(still === 1n && gone === 0n, 'refused delete left the node; detach delete removed it');
      return plain({ refused, detachCounters: detached.counters });
    }));
    out.push(await check('M08', t, async () => {
      const old = (await adapter.run("MATCH ()-[r:LOCATED_AT]->() RETURN elementId(r), properties(r), elementId(startNode(r)), elementId(endNode(r))")).rows[0];
      const [oldId, props] = old;
      // Failed replacement: rolled back, the old relationship stays.
      const tx1 = await adapter.begin();
      await tx1.run('MATCH (a),(b) WHERE elementId(a)=$a AND elementId(b)=$b CREATE (a)-[r:STORED_AT]->(b) SET r = $props', { a: id.b, b: id.d, props });
      const failed = await tx1.run('MATCH ()-[r]->() WHERE elementId(r)=$eid DELETE r RETURN 1/0', { eid: oldId }).then(() => null, (e) => e.message);
      await tx1.rollback().catch(() => {});
      const oldStill = await count(adapter, 'MATCH ()-[r]->() WHERE elementId(r)=$eid RETURN count(r)', { eid: oldId });
      const noPartial = await count(adapter, 'MATCH ()-[r:STORED_AT]->() RETURN count(r)');
      // Successful replacement with a new type and end node.
      const tx2 = await adapter.begin();
      const created = await tx2.run('MATCH (a),(b) WHERE elementId(a)=$a AND elementId(b)=$b CREATE (a)-[r:STORED_AT]->(b) SET r = $props RETURN r', { a: id.b, b: id.d, props });
      await tx2.run('MATCH ()-[r]->() WHERE elementId(r)=$eid DELETE r', { eid: oldId });
      await tx2.commit();
      const replacement = created.rows[0][0];
      const oldGone = await count(adapter, 'MATCH ()-[r]->() WHERE elementId(r)=$eid RETURN count(r)', { eid: oldId });
      const newThere = (await adapter.run('MATCH ()-[r]->() WHERE elementId(r)=$eid RETURN r', { eid: replacement.id })).rows[0][0];
      assert(failed && oldStill === 1n && noPartial === 0n, 'failed replacement left the old relationship and no new one');
      assert(oldGone === 0n && newThere.type === 'STORED_AT' && newThere.end === id.d && newThere.properties.mode === 'permanent', 'replacement committed');
      return plain({ oldId, failedWith: failed, replacement: newThere });
    }));
    out.push(await check('M09', t, async () => {
      const before = await count(adapter, 'MATCH (n:Component) RETURN count(n)');
      const e = await rejects(adapter.run("CREATE (n:Component {key:'a', name:'Again'}) RETURN n"), 'duplicate key accepted');
      const after = await count(adapter, 'MATCH (n:Component) RETURN count(n)');
      assert(before === after, 'no extra node');
      return plain({ kind: e.kind, message: e.message, details: e.details, before, after });
    }));
    out.push(await check('M10', t, async () => {
      const attempt = async (finish) => {
        const tx = await adapter.begin();
        const n = (await tx.run('CREATE (n:M10 {step: 1}) RETURN elementId(n)')).rows[0][0];
        await tx.run('MATCH (n),(c) WHERE elementId(n)=$n AND elementId(c)=$c CREATE (n)-[:M10_LINK]->(c)', { n, c: id.c });
        await tx[finish]();
        return { nodes: await count(adapter, 'MATCH (n:M10) RETURN count(n)'), links: await count(adapter, 'MATCH ()-[r:M10_LINK]->() RETURN count(r)') };
      };
      const rolledBack = await attempt('rollback');
      const committed = await attempt('commit');
      await adapter.run('MATCH (n:M10) DETACH DELETE n');
      assert(rolledBack.nodes === 0n && rolledBack.links === 0n, 'rollback left nothing');
      assert(committed.nodes === 1n && committed.links === 1n, 'commit made both visible');
      return plain({ rolledBack, committed });
    }));
    return out;
  }

  /** M11: a write against a read-only store must be refused by the store. */
  async function readOnlyWrite(adapter) {
    return check('M11', adapter.name, async () => {
      const e = await rejects(adapter.run("CREATE (n:ReadOnlyProbe) RETURN n"), 'write accepted on a read-only store');
      const nodes = await count(adapter, 'MATCH (n:ReadOnlyProbe) RETURN count(n)');
      assert(e.kind === 'database' && nodes === 0n, `kind ${e.kind}`);
      return { kind: e.kind, message: e.message, details: e.details };
    });
  }

  /** M12: write a marker before the store is closed; check it after reopen. */
  async function persistenceWrite(adapter) {
    const r = await adapter.run('CREATE (n:M12Marker {at: $at}) RETURN elementId(n)', { at: new Date().toISOString() });
    return r.rows[0][0];
  }

  async function persistenceCheck(adapter, eid) {
    return check('M12', adapter.name, async () => {
      const r = await adapter.run('MATCH (n:M12Marker) WHERE elementId(n) = $eid RETURN n.at', { eid });
      assert(r.rows.length === 1, 'marker missing after reopen');
      return { eid, at: r.rows[0][0] };
    });
  }

  Object.assign(window.phase0.suites, { transactions, mutations, readOnlyWrite, persistenceWrite, persistenceCheck });
})();
