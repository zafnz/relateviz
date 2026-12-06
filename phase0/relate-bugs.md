# Relate issues found in Phase 0

Two issues found while testing Relate v1.5.0 for RelateViz, written to be
filed on the Relate issue tracker as they stand. Each was reproduced with
the Relate CLI alone. See [RESULTS.md](RESULTS.md) for how RelateViz is
affected.

---

## HTTP Query API: CORS preflight omits `DELETE`, so browsers cannot roll back an explicit transaction

### Summary

The CORS preflight for the HTTP Query API answers
`Access-Control-Allow-Methods: GET, POST, OPTIONS`. Rolling back an explicit
transaction is `DELETE /db/{databaseName}/query/v2/tx/{id}`. A browser page
on an allowlisted origin other than the server's own can therefore begin and
commit a transaction but cannot roll it back. The browser blocks the request
after the preflight. The server itself accepts the same `DELETE` from that
origin and rolls back correctly.

### Version and environment

- Relate v1.5.0 (`2e1b4ad81adb06a7d248f861cfc788a4fb9dfc68`), `relate-linux-arm64`
- Chromium 159 (headless); any browser that enforces CORS is affected
- Still present on Relate `main` at `682272563ce1a125d546cf79f102530ffff7ea70`
  (version 1.5.1), for loopback and `--origin` allowlisted origins alike

### Steps to reproduce

Start a server:

```sh
relate serve --database :memory: --http 7480 --auth demo:demo-pass
```

1. Preflight for `DELETE` from a loopback origin, which is allowlisted by
   default:

   ```sh
   curl -si -X OPTIONS http://127.0.0.1:7480/db/neo4j/query/v2/tx/tx-0 \
     -H 'Origin: http://127.0.0.1:8000' \
     -H 'Access-Control-Request-Method: DELETE' \
     -H 'Access-Control-Request-Headers: authorization'
   ```

   ```text
   HTTP/1.1 204 No Content
   access-control-allow-methods: GET, POST, OPTIONS
   access-control-allow-headers: Authorization, Content-Type, sentry-trace, baggage
   access-control-allow-origin: http://127.0.0.1:8000
   ```

2. From a page served at `http://127.0.0.1:8000/`, run in the console:

   ```js
   const auth = 'Basic ' + btoa('demo:demo-pass');
   const base = 'http://127.0.0.1:7480/db/neo4j/query/v2';
   const begin = await fetch(base + '/tx', {
     method: 'POST',
     headers: { Authorization: auth, 'Content-Type': 'application/json' },
     body: JSON.stringify({ statement: 'CREATE (n:Probe) RETURN count(n) AS n' }),
   }).then((r) => r.json());
   await fetch(base + '/tx/' + begin.transaction.id, { method: 'DELETE', headers: { Authorization: auth } });
   ```

   The begin succeeds (201, `transaction.id` `tx-0`). The rollback rejects
   with `TypeError: Failed to fetch`, and the console shows:

   ```text
   Access to fetch at 'http://127.0.0.1:7480/db/neo4j/query/v2/tx/tx-0' from
   origin 'http://127.0.0.1:8000' has been blocked by CORS policy: Method
   DELETE is not allowed by Access-Control-Allow-Methods in preflight response.
   ```

3. The server accepts the same request when no preflight is involved:

   ```sh
   curl -si -X DELETE http://127.0.0.1:7480/db/neo4j/query/v2/tx/tx-0 \
     -u demo:demo-pass -H 'Origin: http://127.0.0.1:8000'
   ```

   ```text
   HTTP/1.1 202 Accepted
   access-control-allow-origin: http://127.0.0.1:8000
   ```

   A following `MATCH (n:Probe) RETURN count(n)` returns 0.

### Expected behaviour

A browser page on an allowlisted origin can roll back an explicit transaction
it began. The preflight answer lists `DELETE`, which the
[browser-request guards](docs/api/http/spec.md#browser-request-guards-csrf--dns-rebinding)
already cover for allowlisted origins
([ADR-0455](docs/adr/0455-state-changing-method-origin-guard.md)).

### Actual behaviour

The preflight omits `DELETE`, so the browser never sends the rollback. The
transaction stays open until its idle expiry (60 s by default, ADR-0435). If
it wrote, it may hold the single writer until then.

### Notes

- The current behaviour matches the
  [CORS section of the HTTP spec](docs/api/http/spec.md#cors-and-the-origin-allowlist),
  which lists exactly `GET, POST, OPTIONS`. But the same spec documents
  `DELETE` as the rollback route and guards it for browser origins, and
  [ADR-0237](docs/adr/0237-query-api-tx-routes.md) names browser clients
  that close transactions with `DELETE /tx/{id}`: the JS Query API
  wrapper's managed transactions and Neo4j Browser. Those clients hit the
  same block from a hosted, allowlisted origin.
- Commit is unaffected because it is a `POST`. Same-origin pages are
  unaffected because no preflight is sent.
- Suggested fix: add `DELETE` to `Access-Control-Allow-Methods` and to the
  spec's CORS section.

---

## `db.ontology.apply()` fails with a generated-syntax error when a relationship endpoint is a node with no properties

### Summary

An ontology document that `db.ontology.set` accepts fails
`db.ontology.apply()` with `SyntaxError: implies in-situ reference must name
a declared node type` when a relationship's endpoint is a node with no
properties. The conversion skips the property-less node (a node element type
without properties is not valid graph type syntax). The relationship then
refers to that node in the generated graph type, and the generated text fails
to parse. The documentation says such a case fails as a named conversion
failure or is skipped and reported, never as an internal error.

### Version and environment

- Relate v1.5.0 (`2e1b4ad81adb06a7d248f861cfc788a4fb9dfc68`), `relate-linux-arm64`
- `RELATE_PREVIEW=ontology`

### Steps to reproduce

```sh
DOC='{"schema":"https://neo4j.com/docs/ontology-graph-spec/1.1.0/schema.json","version":"1","id":"empty-node","nodes":{"tag":{"label":"Tag"},"item":{"label":"Item","properties":{"name":{"type":"STRING"}}}},"relationships":{"tagged":{"type":"TAGGED","from":{"node":"item"},"to":{"node":"tag"}}}}'

RELATE_PREVIEW=ontology relate query --database ./repro.rl --mode jsonl \
  "CALL db.ontology.set('$DOC'); CALL db.ontology.apply() YIELD constraintsCreated, skipped RETURN constraintsCreated, skipped"
```

```text
syntax error: SyntaxError: implies in-situ reference must name a declared node type
statement 2 of 2 failed; 1 completed and committed; 0 not run
{"error":{"code":"validation_error","exit_code":6,"kind":"syntax","message":"syntax error: SyntaxError: implies in-situ reference must name a declared node type","retryable":false,"statement":2,"statements":2,"committed":1}}
```

`set` succeeded (statement 1 committed); `apply` failed. `SHOW CURRENT GRAPH
TYPE` still shows `{}`.

For comparison:

- The same document without the relationship applies, reporting the node as
  skipped:

  ```text
  {"constraintsCreated":0,"constraintsDropped":0,"skipped":["element type tag has no representable content"]}
  ```

- Writing the node element type directly is refused, in every form tried:

  ```cypher
  ALTER CURRENT GRAPH TYPE SET { (:Tag =>) };       -- SyntaxError: single-label node type with empty property set
  ALTER CURRENT GRAPH TYPE SET { (:Tag => {}) };    -- same error
  CREATE GRAPH TYPE t { (:Tag =>) };                -- same SyntaxError, prefixed "semantic error"
  ALTER CURRENT GRAPH TYPE SET { (:Tag => :Thing) } -- accepted (implied label, no properties)
  ```

### Expected behaviour

From the [`db.ontology.apply()` reference](docs/reference/ontology-procedures.md#dbontologyapply):
"`apply` fails loudly when a valid document cannot be expressed as a CIP-176
graph type — a construct the conversion cannot express is a named failure,
never a silent coercion, while a part that merely has no graph-type
equivalent is skipped and reported" (ADR-0364 §3, ADR-0667), and a stored
document "fails here with its own envelope — never an internal error".

One of:

1. The relationship applies with its endpoint constrained by label only. The
   relationship type, its property types and the `Item` element type are
   all expressible.
2. `apply` fails with a named conversion failure that identifies the
   relationship and its property-less endpoint.
3. The relationship is skipped and reported, as the node is.

### Actual behaviour

`apply` fails with a parser error about a graph type the user never wrote,
with no reference to the ontology entries involved.

### Notes

- A node with only a label is a natural ontology entry for an entity whose
  properties are not modelled yet, and the 1.1.0 schema accepts it.
- The standalone refusal of `(:Tag =>)` is not described in the
  [graph types section of the Cypher reference](docs/reference/cypher-syntax.md#graph-types)
  either. If it is intended, documenting it would help.
