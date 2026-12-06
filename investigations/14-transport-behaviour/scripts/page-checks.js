// Issue #14 checks that run inside the browser page, against one target:
//   { http: base URL of the server ('' for the page's own origin),
//     headers: extra HTTP headers (the front server's session header),
//     bolt: Bolt URL for the driver (WebSocket in the browser build),
//     user, password }
// Each check returns plain data: what the transport reported, never a
// verdict. scripts/run-checks.js decides what passed.
//
// Loaded after neo4j-web.min.js; exposes window.issue14.

'use strict';
(() => {
  // About 400 million rows: far longer than any budget used here, and under
  // the expression memory limit (a WHERE on the same rows is not).
  const SLOW = 'UNWIND range(1,20000) AS a UNWIND range(1,20000) AS b RETURN count(*) AS n';

  function err(e) {
    if (!e) return null;
    return { name: e.name, code: e.code || null, message: String(e.message || e).slice(0, 300), retriable: e.retriable };
  }

  // ------------------------------------------------------------------ HTTP

  function httpClient(t) {
    const auth = 'Basic ' + btoa(`${t.user}:${t.password}`);
    async function call(method, path, body, opts = {}) {
      const started = performance.now();
      try {
        const res = await fetch(t.http + '/db/neo4j/query/v2' + path, {
          method,
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            authorization: opts.auth || auth,
            ...t.headers,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await res.text();
        let json = null;
        try {
          json = JSON.parse(text);
        } catch (_) {}
        const e = json && json.errors && json.errors[0];
        return {
          status: res.status,
          code: e ? e.code : null,
          message: e ? String(e.message).slice(0, 300) : null,
          tx: json && json.transaction ? json.transaction : null,
          values: json && json.data ? json.data.values : null,
          ms: Math.round(performance.now() - started),
        };
      } catch (e) {
        return { status: null, fetchError: err(e), ms: Math.round(performance.now() - started) };
      }
    }
    return {
      run: (statement, params = {}, extra = {}, opts) => call('POST', '', { statement, parameters: params, ...extra }, opts),
      begin: (statement, params = {}) => call('POST', '/tx', statement ? { statement, parameters: params } : {}),
      runIn: (id, statement, params = {}) => call('POST', '/tx/' + id, { statement, parameters: params }),
      commit: (id) => call('POST', '/tx/' + id + '/commit', {}),
      rollback: (id) => call('DELETE', '/tx/' + id),
    };
  }

  async function httpChecks(t) {
    const h = httpClient(t);
    const out = {};
    out.reset = await h.run('MATCH (n) DETACH DELETE n');
    out.constraint = await h.run('CREATE CONSTRAINT u_k IF NOT EXISTS FOR (n:U) REQUIRE n.k IS UNIQUE');
    await h.run('CREATE (:C {k: 1, v: 0})');

    out.timeoutRequest = await h.run(SLOW, {}, { maxExecutionTime: 1 });
    out.timeoutDefault = await h.run(SLOW);

    // Write-write conflict between two explicit transactions.
    {
      const a = await h.begin('MATCH (n:C {k: 1}) SET n.v = 1 RETURN n.v');
      const b = await h.begin('MATCH (n:C {k: 1}) SET n.v = 2 RETURN n.v');
      const commitA = await h.commit(a.tx && a.tx.id);
      const commitB = await h.commit(b.tx && b.tx.id);
      const after = await h.run('MATCH (n:C {k: 1}) RETURN n.v AS v');
      out.conflict = { beginA: a, beginB: b, commitA, commitB, valueAfter: after.values };
    }

    // Two transactions creating the same unique key (commit-time uniqueness).
    {
      const a = await h.begin('CREATE (:U {k: 1}) RETURN 1');
      const b = await h.begin('CREATE (:U {k: 1}) RETURN 1');
      const commitA = await h.commit(a.tx && a.tx.id);
      const commitB = await h.commit(b.tx && b.tx.id);
      const after = await h.run('MATCH (n:U {k: 1}) RETURN count(n) AS n');
      out.uniqueConcurrent = { beginA: a, beginB: b, commitA, commitB, countAfter: after.values };
    }
    out.uniqueAutoCommit = await h.run('CREATE (:U {k: 1})');

    // A failed statement inside a transaction, then what is still accepted.
    {
      const tx = await h.begin('CREATE (:F {k: 1}) RETURN 1');
      const id = tx.tx && tx.tx.id;
      const failed = await h.runIn(id, 'RETURN 1 / 0 AS x');
      const next = await h.runIn(id, 'RETURN 1 AS x');
      const commit = await h.commit(id);
      const rollback = await h.rollback(id);
      const after = await h.run('MATCH (n:F) RETURN count(n) AS n');
      out.failedInTx = { begin: tx, failed, next, commit, rollback, countAfter: after.values };
    }
    // The same with a rollback straight after the failure.
    {
      const tx = await h.begin('CREATE (:F {k: 2}) RETURN 1');
      const id = tx.tx && tx.tx.id;
      const failed = await h.runIn(id, 'RETURN 1 / 0 AS x');
      const rollback = await h.rollback(id);
      out.failedThenRollback = { failed, rollback };
    }

    out.invalidCypher = await h.run('MATC (n) RETURN n');
    out.badCredentials = await h.run('RETURN 1', {}, {}, { auth: 'Basic ' + btoa(`${t.user}:wrong`) });
    out.emptyResult = await h.run('MATCH (n:Missing) RETURN n');
    return out;
  }

  // ------------------------------------------------------------------ Bolt

  async function boltChecks(t, neo4j) {
    const out = {};
    const config = { disableLosslessIntegers: true, logging: undefined };
    const driver = neo4j.driver(t.bolt, neo4j.auth.basic(t.user, t.password), config);
    const s = () => driver.session();
    async function run(statement, params = {}, txConfig) {
      const session = s();
      const started = performance.now();
      try {
        const r = await session.run(statement, params, txConfig);
        return { ok: true, records: r.records.map((x) => x.toObject()), keys: r.records.length ? r.records[0].keys : [], ms: Math.round(performance.now() - started) };
      } catch (e) {
        return { ok: false, error: err(e), ms: Math.round(performance.now() - started) };
      } finally {
        await session.close();
      }
    }
    async function attempt(fn) {
      try {
        return { ok: true, value: await fn() };
      } catch (e) {
        return { ok: false, error: err(e) };
      }
    }
    try {
      const info = await driver.getServerInfo();
      out.serverInfo = { agent: info.agent, protocolVersion: info.protocolVersion };
    } catch (e) {
      out.serverInfo = { error: err(e) };
      await driver.close();
      return out;
    }
    out.reset = await run('MATCH (n) DETACH DELETE n');
    await run('CREATE CONSTRAINT u_k IF NOT EXISTS FOR (n:U) REQUIRE n.k IS UNIQUE');
    await run('CREATE (:C {k: 1, v: 0})');

    {
      const session = s();
      const r = await session.run('CREATE (n:Probe)-[r:LINK]->(m:Probe) RETURN n, r, m, id(n) AS nid, id(r) AS rid, elementId(n) AS neid');
      const rec = r.records[0];
      out.identity = {
        nodeElementId: rec.get('n').elementId,
        nodeIdentity: rec.get('n').identity,
        relElementId: rec.get('r').elementId,
        relStartElementId: rec.get('r').startNodeElementId,
        serverElementId: rec.get('neid'),
        summaryProtocol: r.summary.server.protocolVersion,
      };
      await session.close();
    }

    out.timeoutRequest = await run(SLOW, {}, { timeout: 1000 });
    out.timeoutDefault = await run(SLOW);

    // Write-write conflict between two unmanaged (explicit) transactions.
    {
      const sa = s();
      const sb = s();
      const a = sa.beginTransaction();
      const b = sb.beginTransaction();
      const runA = await attempt(() => a.run('MATCH (n:C {k: 1}) SET n.v = 1 RETURN n.v').then(() => 'ok'));
      const runB = await attempt(() => b.run('MATCH (n:C {k: 1}) SET n.v = 2 RETURN n.v').then(() => 'ok'));
      const commitA = await attempt(() => a.commit().then(() => 'ok'));
      const commitB = await attempt(() => b.commit().then(() => 'ok'));
      await sa.close();
      await sb.close();
      const after = await run('MATCH (n:C {k: 1}) RETURN n.v AS v');
      out.conflict = { runA, runB, commitA, commitB, valueAfter: after.records };
    }

    // Two transactions creating the same unique key.
    {
      const sa = s();
      const sb = s();
      const a = sa.beginTransaction();
      const b = sb.beginTransaction();
      const runA = await attempt(() => a.run('CREATE (:U {k: 1})').then(() => 'ok'));
      const runB = await attempt(() => b.run('CREATE (:U {k: 1})').then(() => 'ok'));
      const commitA = await attempt(() => a.commit().then(() => 'ok'));
      const commitB = await attempt(() => b.commit().then(() => 'ok'));
      await sa.close();
      await sb.close();
      const after = await run('MATCH (n:U {k: 1}) RETURN count(n) AS n');
      out.uniqueConcurrent = { runA, runB, commitA, commitB, countAfter: after.records };
    }
    out.uniqueAutoCommit = await run('CREATE (:U {k: 1})');

    // A failed statement inside an explicit transaction.
    {
      const session = s();
      const tx = session.beginTransaction();
      await tx.run('CREATE (:F {k: 1})');
      const failed = await attempt(() => tx.run('RETURN 1 / 0 AS x').then(() => 'ok'));
      const next = await attempt(() => tx.run('RETURN 1 AS x').then(() => 'ok'));
      const commit = await attempt(() => tx.commit().then(() => 'ok'));
      const rollback = await attempt(() => tx.rollback().then(() => 'ok'));
      await session.close();
      const after = await run('MATCH (n:F) RETURN count(n) AS n');
      out.failedInTx = { failed, next, commit, rollback, countAfter: after.records };
    }

    // A managed transaction (executeWrite) that loses a write-write conflict
    // on its first attempt: does the driver retry it without telling us?
    async function managed(driverConfig) {
      const d = neo4j.driver(t.bolt, neo4j.auth.basic(t.user, t.password), { ...config, ...driverConfig });
      const session = d.session();
      const rival = d.session();
      let attempts = 0;
      const result = await attempt(() =>
        session.executeWrite(async (tx) => {
          attempts += 1;
          await tx.run('MATCH (n:C {k: 1}) SET n.v = $v', { v: 100 + attempts });
          if (attempts === 1) {
            // A competing commit on the same node while this one is open.
            const r = rival.beginTransaction();
            await r.run('MATCH (n:C {k: 1}) SET n.v = 99');
            await r.commit();
          }
          return attempts;
        })
      );
      await session.close();
      await rival.close();
      await d.close();
      const after = await run('MATCH (n:C {k: 1}) RETURN n.v AS v');
      return { attempts, result, valueAfter: after.records };
    }
    out.managedDefault = await managed({});
    out.managedNoRetry = await managed({ maxTransactionRetryTime: 0 });

    out.invalidCypher = await run('MATC (n) RETURN n');
    {
      const bad = neo4j.driver(t.bolt, neo4j.auth.basic(t.user, 'wrong'), config);
      out.badCredentials = await attempt(() => bad.getServerInfo().then(() => 'ok'));
      await bad.close();
    }
    out.emptyResult = await run('MATCH (n:Missing) RETURN n');
    await driver.close();
    return out;
  }

  async function run(target) {
    const out = { target: target.name };
    out.http = await httpChecks(target);
    out.bolt = await boltChecks(target, window.neo4j);
    return out;
  }

  /** Origin checks for a page on another origin: one query each way, and a
   * rollback through `DELETE`. */
  async function originChecks(t) {
    const h = httpClient(t);
    const out = {};
    out.httpQuery = await h.run('RETURN 1 AS x');
    const begin = await h.begin('RETURN 1 AS x');
    out.httpBegin = begin;
    if (begin.tx) {
      out.httpRollback = await h.rollback(begin.tx.id);
      // Close it properly so the store is not left with an open transaction.
      out.httpCommitAfter = await h.commit(begin.tx.id);
    }
    const driver = window.neo4j.driver(t.bolt, window.neo4j.auth.basic(t.user, t.password), { disableLosslessIntegers: true, connectionTimeout: 5000 });
    try {
      const info = await driver.getServerInfo();
      out.bolt = { ok: true, protocolVersion: info.protocolVersion };
    } catch (e) {
      out.bolt = { ok: false, error: err(e) };
    }
    await driver.close();
    return out;
  }

  window.issue14 = { run, originChecks };
})();
