# RelateViz — Phase 0

## 1. Objective and scope

Phase 0 establishes whether the intended RelateViz architecture is viable and provides small, executable examples of the database operations required by V2–V5. Its deliverable is a disposable end-to-end prototype, a repeatable set of integration experiments and a record of the architectural decisions resulting from them.

Read `PROJECT.md` before beginning. There is no separate production V1 release. Once Phase 0 is complete and its findings have been reviewed, development proceeds directly to V2.

### Clarification to PROJECT.md

The default for opening an existing local database is **read-write**, not read-only. `--read-only` explicitly selects read-only access. `--write` may be retained as an explicit, redundant selection. Database creation requires `--create`, must not overwrite an existing store, and requires writable access.

Writable database access is not consent to create presentation metadata. If an existing RelateViz configuration is active, changes can be saved back to that configuration. If there is no active configuration, a presentation change must not silently create an ontology or sidecar. The user must choose a sidecar, ontology storage or in-memory changes before new persistent presentation storage is created. A graph mutation and a presentation-only change are distinct operations.

This clarification supersedes the conflicting access-mode default in `PROJECT.md`. Do not modify `PROJECT.md` as part of Phase 0.

### Constraints

- Prefer Rust for the native executable, to reuse the Relate engine and upstream server components. Keep product logic in JavaScript or TypeScript where practical.
- Use an existing browser-compatible Bolt driver and standard Relate HTTP Query API. Do not implement a new database wire protocol.
- Support both HTTP and Bolt if their differences can be contained in small transport-specific functions or adapters. Do not duplicate graph exploration, editing or rendering logic.
- Prefer one externally accessible UI port for embedded databases and remote proxy connections. Internal loopback listeners are acceptable.
- Use existing upstream APIs and libraries without modifying or forking Relate unless an unavoidable issue is identified and reviewed.
- Treat documented Relate behaviour as the contract. Tests establish that RelateViz can consume it, not that the entire engine is correct. Investigate and report apparent upstream discrepancies instead of building extensive workarounds.
- Use a small fixture graph. No performance benchmarks, historical storage compatibility tests, production renderer, full editor, undo framework, automated backups or comprehensive browser automation infrastructure.
- All test writes must target disposable databases. Never run mutation or schema experiments against a user's existing database.
- Project code is Apache-2.0. Check the licences of copied code and bundled dependencies; retain required licence and notice files. Reusing the Playground is optional and not a prerequisite.

## 2. Execution approach and deliverables

Use a single small native test executable, one static browser test page and a shared set of query experiments. The executable should exercise the intended CLI and hosting model, but need not be the production implementation. The browser page may expose buttons to connect, execute a query, run the integration checks and display raw responses and a small graph.

Suggested layout, not a mandatory framework:

```text
phase0/
  Cargo.toml
  Cargo.lock
  src/main.rs
  web/
    index.html
    test.js
  fixtures/
    graph.cypher
    ontology.json
    styles.json
  tests/
    discovery.js
    values.js
    mutations.js
    ontology.js
  README.md
  RESULTS.md
```

Record the exact upstream release or Git commit, Rust toolchain, JavaScript runtime used for development, driver version and browser version. Pin dependencies and keep the engine and server crates on the same upstream revision. Inspect the upstream `relate serve` implementation for initialisation, authentication, listeners and shutdown rather than inventing replacements. The baseline documentation inspected during planning describes Relate 1.0.1; select and record the actual revision used at execution time.

The standalone Relate CLI may be used to create reference fixtures and run a reference remote server. It must not be required by the delivered native executable at runtime. Do not count a prototype that shells out to `relate serve` for embedded hosting as a successful native embedding test.

Run the same application-level query cases against HTTP and Bolt where possible. The tests may be plain JavaScript functions using simple assertions. For native hosting and proxying, use a representative subset to establish that the same browser client works without rewriting the feature logic. No need to run the entire suite against every combination of store format, browser and operating system.

Suggested sequence:

1. Build the fixture and establish direct browser connectivity to a reference Relate server.
2. Compare the two transports and inspect representative graph results.
3. Build the native executable, embedded hosting and single-port routing; establish remote proxy modes.
4. Validate the CLI, browser lifecycle and VS Code Remote SSH workflow.
5. Complete discovery, graph values, mutations and configuration/ontology experiments. These may run earlier where convenient.
6. Document findings and recommend the V2 architecture.

Tests use stable IDs below for reporting. Mark each **PASS**, **FAIL**, **BLOCKED**, or **NOT RUN**, with evidence. A failed optional experiment is a finding, not a mandate to implement a workaround. Record documented-but-unavailable operations separately from test harness errors.

## 3. Test fixtures

Use one small domain-neutral graph with a few labels, directed relationships and representative property types. Fixture identifiers such as `key` are for assertions only; the product must not assume a key property exists in arbitrary databases.

### 3.1 Baseline graph

Save the following as `fixtures/graph.cypher`. Execute each statement separately when using a single-statement network API.

```cypher
CREATE (a:Component:Featured {key:'a', name:'Alpha', rank:1, active:true}),
       (b:Component {key:'b', name:'Beta', rank:2}),
       (c:Location {key:'c', name:'Gamma'}),
       (d:Location {key:'d', name:'Delta'}),
       (e:Component {key:'e', name:'Epsilon'}),
       (f {key:'f', name:'Unlabelled'}),
       (a)-[:CONNECTS_TO {channel:'primary', weight:1.5}]->(b),
       (a)-[:CONNECTS_TO {channel:'secondary', weight:2.5}]->(b),
       (b)-[:CONNECTS_TO {channel:'reverse'}]->(a),
       (a)-[:CONNECTS_TO {channel:'loop'}]->(a),
       (b)-[:LOCATED_AT {mode:'permanent'}]->(c),
       (d)-[:LINKED_TO]->(e);

CREATE CONSTRAINT phase0_component_key
FOR (n:Component) REQUIRE n.key IS UNIQUE;

CREATE INDEX phase0_location_name
FOR (n:Location) ON (n.name);
```

Expected baseline: six nodes, six relationships, two parallel edges, opposite directions, a self-loop, an isolated unlabelled node and a disconnected two-node component. `Component` has three instances, `Featured` one, and `Location` two. One property (`rank`) is absent on some Component nodes, and `weight` is absent on some CONNECTS_TO relationships. Observed property metadata can be grouped by complete label set rather than by individual label.

Use a separate typed-value fixture or temporary node for nontrivial property types. At minimum test a large integer (`9007199254740993`), a float, boolean, string, list, date, datetime, duration and a spatial point where supported. Include a nested map/list in a query result even if it is not a valid stored property type. Do not assume query-value types and storable property types are identical.

### 3.2 Store variants

Create a baseline `.rl` file, a directory store containing the same graph, and an empty in-memory database. Create independent copies or recreate the baseline for mutation and ontology suites. Copy a single-file store only while it is closed; use complete directory-store copies or regenerate those fixtures. Do not copy an open store as a backup.

Use the stock Relate v1.5.0 CLI for the initial reference server and fixture comparisons. Use a matching executable on `PATH`, or download the binary for the OS and architecture where it will run, verify it against the release's signed checksums and place it under the checkout's ignored `bin/` directory. Keep binaries for a shared checkout separate, for example `bin/linux/relate` and `bin/macos/relate`. Run `relate --version` (or the local binary by path) and record the version with the results. When updating the embedded crates, update the reference release in the same change. [Relate v1.5.0 release assets](https://github.com/relatedb/relate/releases/tag/v1.5.0)

Enable HTTP and Bolt on the **same** fixture database. The example uses a CLI on `PATH` and credentials for disposable tests only. Substitute the binary's path when using a checkout-local copy.

```sh
RELATE_PREVIEW=ontology relate serve \
  --database ./phase0-work/reference.rl \
  --http 7474 --bolt 7687 \
  --auth phase0:phase0-test-only
```

Prepare this store before starting the server. Enable the ontology preview before opening stores that require ontology operations, including in the embedded process. Use the upstream revision's supported mechanism. Also test one server without the preview enabled to establish capability detection and diagnostics.

### 3.3 Ontology and style fixtures

Create a valid Ontology Graph Spec 1.1.0 JSON document. The following is a starting fixture; validate it against the schema and adjust only as required by the pinned version. Its `relateviz` metadata is an experimental format, not the final V4 configuration contract.

```json
{
  "schema": "https://neo4j.com/docs/ontology-graph-spec/1.1.0/schema.json",
  "id": "phase0",
  "version": "1",
  "description": "Phase 0 graph fixture",
  "nodes": {
    "component": {
      "label": "Component",
      "properties": {
        "key": {"type": "STRING", "key": true},
        "name": {"type": "STRING", "must_exist": true}
      },
      "extensions": {
        "custom": {
          "relateviz": {"shape": "rectangle", "caption": "{name}", "colour": "#8040C0"},
          "other_tool": {"retain": true, "nested": [1, "two", {"three": false}]}
        }
      }
    },
    "location": {
      "label": "Location",
      "properties": {"key": {"type": "STRING", "key": true}}
    }
  },
  "relationships": {
    "located_at": {
      "type": "LOCATED_AT",
      "from": {"node": "component"},
      "to": {"node": "location"},
      "properties": {"mode": {"type": "STRING"}},
      "extensions": {
        "custom": {"relateviz": {"lineStyle": "dotted", "caption": "LOCATED_AT ({mode})"}}
      }
    }
  },
  "extensions": {
    "custom": {"relateviz": {"formatVersion": 1, "layout": {"physics": true}}}
  }
}
```

For the sidecar, use a small independent JSON document with a version, at least one node styling rule and one relationship styling rule. Use a different colour from the ontology fixture so selection precedence is observable. No final style schema or editing controls are required in this phase.

## 4. Transport experiments

### T01 — Direct HTTP from a static browser application

Serve the test page using an ordinary static development server on loopback. Connect directly to the reference HTTP endpoint; no RelateViz backend or proxy. Execute `RETURN $value AS value` with a parameter and then a graph query returning both nodes and relationships.

Example request contract:

```text
POST /db/neo4j/query/v2
Authorization: Basic <test credentials>
Content-Type: application/json
Accept: application/vnd.neo4j.query
```

```json
{"statement":"RETURN $value AS value","parameters":{"value":"phase0"}}
```

Check that the browser can read the actual response, including CORS preflight; a successful curl request alone is insufficient. Inspect field names, records, graph value encoding, mutation counters and error envelopes. Use typed response encoding and, for typed parameters, the documented typed request content type and value format.

**Pass:** Authenticated browser queries work and the responses provide sufficient information to consume graph entities. Record server origin configuration and the actual request/response samples (with credentials removed).

### T02 — Direct Bolt from the same page

Use the browser build of the Neo4j JavaScript driver against the reference server using `bolt://127.0.0.1:7687`. Establish a session, execute the same scalar and graph queries, then close the session and driver. Confirm the browser uses WebSocket transport and record any required origin or driver compatibility settings.

**Pass:** The existing driver can execute queries directly from the browser and supplies usable graph values. No native Bolt client implementation is required for direct browser use.

### T03 — Shared result handling and transport selection

Run the shared discovery, graph values, mutation and ontology tests in sections 7–10 through both working direct transports. Implement only the small amount of shared query/result handling necessary for these experiments. Retain raw values alongside normalised samples for diagnosis.

Compare query parameters, row/column representation, graph values, identity, transactions, errors and supported value types. HTTP and Bolt identifiers need not have identical strings. An HTTP entity identifier may differ from the Cypher `elementId()` string; confirm how to address the original entity. Do not strip prefixes from IDs or assume cross-database uniqueness without evidence. Preserve integer precision without coercing every value to a JavaScript `Number`.

**Pass:** A shared graph extraction and query/mutation test suite works through both clients, or one transport is shown to be sufficient and the other has a documented reason for deferral. Record transport-specific code and limitations; choose both only if the differences are reasonably localised. UI connection and diagnostic code may legitimately be protocol-aware.

### T04 — Transactions and errors

For each supported transport, start an explicit transaction, execute a parameterised write, read its result in the transaction, commit and confirm visibility in a subsequent query. Repeat with rollback and confirm no persisted change. For HTTP, exercise transaction begin, statement, commit and rollback endpoints; for Bolt, use the driver's transaction API. No custom transaction protocol.

Check invalid credentials, unreachable endpoint, invalid Cypher and a constraint violation. Distinguish HTTP status and structured database errors, and distinguish Bolt driver failures from database failures. Also determine how preview-disabled ontology calls are reported.

**Pass:** Transaction state is usable and errors can be presented without confusing failures with empty results. Partial limitations are recorded.

## 5. Native executable, hosting and proxy experiments

### N01 — Independent native build and asset bundle

Build an executable outside the upstream Relate repository, using the engine and relevant server libraries as dependencies. Try pinned Git dependencies if upstream server crates are not published. Record crate locations, features and any required build/link configuration.

Bundle the test HTML, JavaScript, styles and any browser driver dependency into the binary. Run it from an unrelated working directory with no frontend files, no Node runtime requirement and no `relate` binary on PATH. Use `relateviz` as the prototype command name.

**Pass:** The binary serves the test page and its assets independently. The embedded mode opens a store and runs an actual query without spawning `relate serve`. A successful developer-machine build alone is not proof of portable distribution; record runtime dynamic-library requirements and the tested platform. Full release packaging is later work.

### N02 — Local stores and access modes

Exercise the following using the prototype or small native experiments:

```sh
relateviz fixture.rl
relateviz ./fixture-directory/
relateviz :memory:
relateviz new.rl --create
relateviz fixture.rl --read-only
```

Verify that existing stores open and return the expected fixture, default local access permits writes, read-only mode rejects a write through the network interface, and explicit creation produces an empty database. Check missing paths without `--create`, creation against an existing path, incompatible flags and a single-file database already held open by a writer. Do not add automatic fallback creation or copy a locked live store. Test shutdown and immediate reopen to establish lock release.

**Pass:** Intended access modes and creation behaviour are enforceable by the native integration; failures produce a useful error. Directory-store or in-memory limitations can be documented without blocking local single-file support.

### N03 — In-process HTTP and Bolt listeners

Use the upstream server components directly. Start HTTP, Bolt, and both at once against a single shared embedded database instance. Run a query through each enabled listener. Write a temporary node using one interface and retrieve it using the other, then remove it. Use the reference CLI server only as a comparison, never as the implementation of this test.

**Pass:** At least one practical server can be embedded. If both work, they share the same graph and do not require opening the store twice. Record public Rust interfaces used, shutdown behaviour and whether upstream code needs changes.

### N04 — Single exposed port for local hosting

Investigate the upstream HTTP extension API first: can it serve the bundled frontend, session/configuration endpoints and ordinary HTTP Query API on one listener? Check static content types, routing and the collision between the UI root and the upstream discovery root.

If it cannot do this cleanly, use a small existing HTTP server/reverse proxy routing database requests to a private loopback listener hosted by the upstream library in the same process. Do not reimplement the Query API merely to serve static assets. Preserve upstream query and transaction semantics. Avoid exposing internal upstream listener addresses to the browser as connection targets.

Start `relateviz fixture.rl --ui 8080`. Using only the browser-visible origin, load the page, execute a parameterised graph query and run an explicit transaction. Check actual network requests: UI assets, lifecycle and database calls must use the same public origin. Try a different public hostname/port or a local port mapping to ensure client connection details derive from the browser's current origin, not the native listener address. If the discovery document is used, ensure its advertised URLs remain usable through the proxy.

**Pass:** A single externally forwarded TCP port is sufficient for the UI and database operations. Private in-process listeners are acceptable. Record the chosen routing method and any limitations.

### N05 — Optional standard listeners

```sh
relateviz fixture.rl --ui 8080 --http 9090 --bolt 1010 --keep-alive
```

Use an ordinary HTTP client on 9090, a standard Bolt client on 1010 and the browser on 8080. Verify that all access the same graph, with the same effective local access mode. Confirm printed addresses are accurate and port conflicts are reported. If only one optional listener is viable, record it separately.

**Pass:** Enabled extra listeners work without a second database instance or additional executable. They are not required by the UI's default single-port workflow.

### N06 — Remote HTTP proxy

Start an independent reference Relate server on a different port. Run:

```sh
relateviz http://127.0.0.1:7474/ --ui 8080
```

The UI should preselect the remote target, obtain credentials as appropriate and access it through the UI origin. Exercise query execution, a write and a transaction. Verify transaction continuation/commit routes, upstream error bodies, typed content headers and authentication pass through correctly. Check that a failed upstream connection is reported as such.

Repeat using an upstream endpoint reachable from the RelateViz host but not directly reachable from the browser (e.g. a loopback service on the SSH host). No additional browser-side forwarding should be required.

**Pass:** The browser communicates only with the RelateViz UI port and the proxy connects from the native host. Credentials are not logged or embedded in static assets. Do not create an unrestricted forward proxy; bind the session to its selected upstream target.

### N07 — Remote Bolt proxy over WebSocket

```sh
relateviz bolt://127.0.0.1:7687 --ui 8080
```

Attempt a same-origin WebSocket reverse proxy to the upstream Bolt listener. Use the existing browser driver, not a new Bolt parser or Bolt-to-HTTP translator. Inspect the driver's actual WebSocket URL and handshake; it may expect the root path, in which case distinguish Upgrade requests from normal UI requests. Check binary frames, subprotocol negotiation if applicable, origin restrictions, authentication, close propagation and direct-address versus routing behaviour. The browser must not be redirected to the upstream host or port.

Run a read, write and transaction. Repeat with a remapped UI port. If useful, try the same WebSocket routing approach for an embedded Bolt listener as an additional experiment.

**Pass:** Bolt works through the UI port without protocol translation. If unsuccessful, record the actual restriction and defer single-port Bolt proxying rather than implementing a substantial protocol stack. HTTP single-port hosting remains independently viable.

### N08 — Connection screen and standalone frontend

Run `relateviz` without arguments. It should serve the test page and a simple URL/credentials form, with no database opened. Establish a direct connection and, if feasible, a proxied connection selected through the form. Restrict proxy establishment to an authorised application session. With a path or URL argument, the same page should receive enough runtime connection information to connect or request credentials automatically.

Serve the same frontend with a generic static server. Verify direct HTTP or Bolt operations without the native session endpoints, and that native-only features can be detected as unavailable. No separate production application build is required.

**Pass:** No-argument startup and an independently hosted frontend work through at least one transport. Dynamic proxy selection in the connection screen may be deferred if command-line proxying works.

### N09 — Minimal security checks

Verify loopback binding by default, explicit broader binding only when requested, authentication on hosted query and native filesystem endpoints, and appropriate Host/origin/session checks. Demonstrate that an unrelated web origin cannot perform authenticated local mutations or sidecar writes merely because the service is on localhost. Preserve legitimate VS Code forwarded origins. Do not expose tokens in printed public URLs, persistent frontend source, diagnostic logs or captured results. Use disposable credentials only.

Verify that a sidecar endpoint addresses only the explicitly selected or derived configuration file; reject arbitrary filesystem paths from browser requests. A remote proxy must not expose general-purpose forwarding to arbitrary destinations through untrusted requests. Document any native TLS limitations and relevant browser mixed-content, CORS or network access restrictions. Phase 0 is not a full security audit, but an unsafe prototype must not be released as V2.

**Pass:** A plausible secure single-user architecture is demonstrated without requiring production authentication infrastructure. Any unresolved material exposure must be addressed before a distributable release.

## 6. CLI, browser launch and lifecycle

These are primarily manual integration checks. Use short configurable grace periods in the prototype so they are quick to repeat. A test-specific timeout is not a commitment to production timing.

### L01 — Browser launch and fallback

Run the executable with and without a database argument. Verify it prints the UI URL before attempting browser launch and prints any additional listener addresses. Set `$BROWSER` to a small executable script that records its arguments; confirm the URL reaches it intact. Then use a real browser launcher. Test a failing launcher, an unset `$BROWSER`, and `--no-browser`. A launch failure must leave a usable printed URL and enough time for manual connection.

Support the normal executable-path form of `$BROWSER`, including the VS Code helper. Establish whether command arguments or a browser-list convention need support; do not shell-evaluate untrusted URLs or invent a full shell parser for Phase 0.

**Pass:** Launching, suppression, fallback and manual access work on the development platform. Record which platform fallbacks were tested rather than claiming untested OS support.

### L02 — VS Code Remote SSH and port remapping

Use VS Code connected to a Linux or other supported remote development host. In the remote integrated terminal, inspect the value of `$BROWSER` and run `relateviz fixture.rl --ui 8080` (or another free port). Confirm the helper opens the browser on the local computer and VS Code forwards the UI port. Load the graph and execute a query. Repeat for a remote HTTP URL and, if N07 passed, a Bolt URL.

Force or arrange a local port remapping, for example by occupying the corresponding local port before forwarding. Check that the UI, database calls, proxy WebSocket if applicable, and heartbeat continue working at the actual forwarded local URL. Inspect the browser network panel and VS Code Ports panel: the UI must not depend on automatic forwarding of a second database port. Repeat a basic single-port check using an ordinary explicit SSH tunnel:

```sh
ssh -L 18080:127.0.0.1:8080 remote-host
```

Open `http://127.0.0.1:18080/` locally. The SSH tunnel and browser run on the client, while the database and executable remain on the remote host.

**Pass:** The actual VS Code `$BROWSER` workflow works without application-specific integration or additional manual port forwarding; remapped local ports are supported. If no VS Code Remote SSH environment is available, mark that part BLOCKED, not PASS. The explicit SSH tunnel is useful partial evidence but is not a substitute for the VS Code launch test.

### L03 — Browser session lifecycle

Use the simplest reliable heartbeat or persistent connection mechanism. Test these scenarios manually:

- Launch without a browser connection yet: the process remains available during the initial grace period.
- Open two tabs; close one: the process and remaining tab continue working.
- Reload the last tab: the process does not exit during the refresh.
- Leave a tab in the background long enough to exercise timer throttling; a live connection should not be mistaken for a closed tab under ordinary use.
- Briefly interrupt the connection and restore it within the configured grace period.
- Close the last tab: the process exits after the grace period and releases the local database lock.
- Repeat with `--keep-alive`: the process and any additional HTTP/Bolt listeners remain available and a new browser tab can connect.
- Press Ctrl+C while a tab is open: the browser shows a disconnected native session, rather than stale connected status, and the local store can be reopened immediately after exit.

Use a distinct tab identifier or equivalent connection tracking. Do not depend solely on page-unload events; these are not guaranteed. Record the tested timeouts and limitations around suspended devices or indefinite network failures. Automatic tab closure cannot be detected instantaneously in every browser/network state.

**Pass:** The intended lifecycle is achievable with a small native/browser mechanism. Extra database listeners do not defeat the normal lifecycle unless `--keep-alive` is set. For independently served static pages there is no native lifecycle to monitor.

## 7. Schema and metadata discovery (V2 and V5)

Run against the unmodified baseline fixture through each candidate browser transport. Assertions should be based on semantic contents, not row order, generated internal IDs or exact human-readable formatting. These commands are starting points from the Relate reference; record actual results and adapt to the pinned release if needed.

| ID | Query | Expected usable information |
| --- | --- | --- |
| D01 | `CALL db.labels()` | Component, Featured and Location. Unlabelled nodes do not become a fictitious label. |
| D02 | `CALL db.relationshipTypes()` | CONNECTS_TO, LOCATED_AT, LINKED_TO. |
| D03 | `CALL db.propertyKeys()` | Includes key, name, rank, active, channel, weight and mode. |
| D04 | `CALL db.schema.nodeTypeProperties()` | Label sets, property names, types and inferred presence. Interpret mandatory status as observed presence, not necessarily enforcement. |
| D05 | `CALL db.schema.relTypeProperties()` | Relationship types, property names, types and inferred presence, including optional weight. |
| D06 | `CALL db.schema.visualization(false)` | Virtual graph with observed directed label/type/label combinations, including CONNECTS_TO and LOCATED_AT. |
| D07 | `SHOW CURRENT GRAPH TYPE` | Current enforced graph type as text; capture the actual baseline representation. |
| D08 | `SHOW CURRENT GRAPH TYPE AS GRAPH` | Graph representation of the declared type; repeat after applying a non-empty type in O03. |
| D09 | `SHOW INDEXES YIELD *` | Includes phase0_location_name, plus any automatically created indexes; capture metadata columns. |
| D10 | `SHOW CONSTRAINTS YIELD *` | Includes phase0_component_key and its target property; capture metadata columns. |
| D11 | `CALL db.ontology.get('json') YIELD ontology RETURN ontology` | Distinguish absence, a stored document and a disabled preview/error; repeat against the ontology fixture. |
| D12 | `MATCH (n) RETURN labels(n) AS labels, count(*) AS count` | Counts per complete label set totalling six; the empty label set is retained. |
| D13 | `MATCH (a)-[r]->(b) RETURN labels(a) AS source, type(r) AS relationship, labels(b) AS target, count(*) AS count` | Observed endpoint label sets and directed relationship counts totalling six. |

Additionally, run a label-wise count using `UNWIND labels(n) AS label` and aggregation, if needed to derive counts for the sidebar. A multi-labelled node contributes to each of its labels; label counts need not sum to the total node count. Verify how unlabelled nodes are counted separately.

Run D01–D08 and D11 against an empty database, then against an empty database with a declared type and/or stored ontology. A missing observed schema does not imply that no declared type or ontology exists. Preserve separate representations for:

- Observed graph structure and property presence.
- Enforced graph type, indexes and constraints.
- Stored ontology, including semantic descriptions and extensions.

**Pass:** Enough of the database structure is discoverable without prior knowledge of the fixture to populate a generic explorer and distinguish the three kinds of schema information. Record any missing procedure or inconvenient output shape. If observed schema procedures are unavailable, establish whether the ordinary Cypher aggregates are a sufficient simple alternative; do not undertake an elaborate schema inference engine in Phase 0.

## 8. Graph values, identity and minimal rendering (V2 and V3)

### G01 — Graph results

Execute each of these queries on the baseline fixture:

```cypher
MATCH (n) RETURN n;
MATCH (a)-[r]->(b) RETURN a, r, b;
MATCH ()-[r]->() RETURN r;
MATCH p=(a:Component {key:'a'})-[:CONNECTS_TO]->(b:Component {key:'b'})-[:LOCATED_AT]->(c) RETURN p;
MATCH (n:Component) RETURN collect(n) AS nodes;
MATCH (n:Component {key:'a'}) RETURN {entity:n, values:[1, 'x', null]} AS result;
RETURN 42 AS number, 'text' AS string, null AS missing;
```

Execute each statement as an individual network request. Confirm column names and records are retained and entity extraction works for direct values, paths and graph values inside lists or maps. Ensure identical entities returned multiple times are deduplicated by reliable identity, not caption or properties. Preserve relationship direction and parallel edges. A relationship-only result may omit endpoint node data; record how to resolve missing endpoints or represent them without fabricating a persistent node. Scalar-only results must remain usable as table/raw results rather than being treated as errors.

**Pass:** The browser can extract the six fixture nodes and six distinct relationships and represent the result as a graph, without making assumptions about labels or property names.

### G02 — Identity and lookup

Retrieve explicit identity expressions alongside graph values:

```cypher
MATCH (n {key:'a'}) RETURN n, elementId(n) AS eid, id(n) AS numericId;
MATCH ()-[r:CONNECTS_TO {channel:'primary'}]->() RETURN r, elementId(r) AS eid, id(r) AS numericId;
```

Compare the graph value's returned ID with the explicit expressions. Perform subsequent parameterised node and relationship lookups using the supported identity form:

```cypher
MATCH (n) WHERE elementId(n) = $eid RETURN n;
MATCH ()-[r]->() WHERE elementId(r) = $eid RETURN r;
```

If the transport instead exposes a numeric identity, use a documented numeric lookup or obtain an explicit element ID using a reliable query. Check that relationship endpoint IDs refer to the corresponding returned nodes. Compare node and relationship identities in separate namespaces; do not assume the two cannot share a numeric ID. Scope identities to the current database/connection and distinguish virtual results from persistent entities.

Close and reopen the local fixture, then repeat a lookup for an unchanged entity. Record identity behaviour. Determine whether deleted IDs can be reused from documentation or a small delete/create experiment; a single test cannot prove that reuse never occurs. Do not build long-term identity or undo assumptions on this experiment.

**Pass:** Existing entities can be addressed reliably within an active database session, including relationship endpoints and entities returned from different queries. Document the selected transport-specific identity strategy and any limits on identity stability.

### G03 — Typed values and round trip

Run a representative typed expression query, adapting expression syntax to the pinned documented Cypher dialect if necessary:

```cypher
RETURN 9007199254740993 AS largeInteger,
       2.5 AS decimal,
       true AS flag,
       date('2026-01-02') AS day,
       datetime('2026-01-02T03:04:05Z') AS timestamp,
       duration('P1DT2H') AS elapsed,
       point({longitude:13.0, latitude:55.6}) AS position,
       [1,2,3] AS items,
       {nested:['text',null]} AS structure;
```

Retrieve actual stored properties as well as returned expressions. Write supported values to a temporary node through typed parameters and retrieve them again, comparing type and value. The HTTP client must use typed JSON requests for values that cannot be represented losslessly with plain JSON; the Bolt client must use the driver's integer and temporal/spatial representations where applicable. In particular, the large integer must remain exactly `9007199254740993`, not `9007199254740992` after JavaScript conversion.

Record any supported property types that one transport cannot write or distinguish. The documented HTTP API, for example, does not supply a native byte-array parameter; do not require parity for such values if it would require protocol workarounds. Preserve distinctions for supported types rather than silently turning all values into strings or converting typed values to an incorrect property type on editing.

**Pass:** Common typed values can be displayed and round-tripped without corruption; any unsupported types have an explicit limitation and a safe read-only/unsupported handling strategy for V3. No need to exercise every possible combination of types.

### G04 — Virtual graph entities

Compare the results of `db.schema.visualization(false)` and `SHOW CURRENT GRAPH TYPE AS GRAPH` with actual graph results. Inspect entity shapes, IDs and whether virtual IDs overlap with persistent entities. If they are not distinguishable from raw entity fields, retain context from the originating schema query/view. Do not attempt to mutate a virtual node to determine whether it is real.

**Pass:** The application can mark schema/ontology-derived objects as non-persistent and keep them out of ordinary data mutation paths. Schema editing in V5 uses schema/ontology operations instead.

### G05 — Disposable physics-driven graph

Use the simplest available force simulation, such as D3-force with SVG, to render actual query results. Load all fixture nodes and relationships, draw directional edges, drag a node and add a neighbouring result without needing a complete application reload. Demonstrate that parallel edges, a self-loop, multiple labels, an isolated node and disconnected components remain present in the graph model; sophisticated rendering of every case is not required.

Use generic labels or a property-derived caption as a test. Show raw query results alongside the graph. Do not build the production renderer, style system, property inspector, layout library or general custom-node framework. The PoC may be discarded.

**Pass:** The browser renders a small interactive graph from real database responses through the chosen hosting path, proving that the CLI/transport/graph representation works end to end. Visual polish and performance are not acceptance criteria.

## 9. Graph editing experiments (V3)

Use a fresh writable fixture copy for each transport or reset the store between runs. Run mutation queries from the browser client, using the identity strategy established in G02 rather than relying on the fixture's key property to target entities. The examples below use `$eid` for the Cypher element ID; substitute the verified identity mechanism where necessary.

| ID | Operation | Example query or procedure | Assertion |
| --- | --- | --- | --- |
| M01 | Create node | `CREATE (n:Temporary) SET n += $props RETURN n` | New identity, expected labels/properties, subsequently readable. |
| M02 | Create edge | `MATCH (a),(b) WHERE elementId(a)=$a AND elementId(b)=$b CREATE (a)-[r:TEST_LINK]->(b) SET r += $props RETURN r` | Correct endpoints, direction and properties. |
| M03 | Change node/edge properties | `MATCH (n) WHERE elementId(n)=$eid SET n += $props RETURN n` and equivalent relationship query | Changed values and preserved unrelated properties. |
| M04 | Remove property | `MATCH (n) WHERE elementId(n)=$eid REMOVE n.temporary RETURN n` and equivalent relationship query | Selected property absent; others unchanged. |
| M05 | Add/remove labels | `MATCH (n) WHERE elementId(n)=$eid SET n:Extra RETURN n`, then `REMOVE n:Extra` in a matched statement | Labels updated without replacing the node. |
| M06 | Delete relationship | `MATCH ()-[r]->() WHERE elementId(r)=$eid DELETE r` | Edge no longer exists; endpoints remain. |
| M07 | Delete node | `MATCH (n) WHERE elementId(n)=$eid DELETE n`; also exercise `DETACH DELETE n` on a test node with incident edges | Correct removal behaviour and informative rejection of an unsafe ordinary deletion. |
| M08 | Change relationship type/endpoints | In one transaction read the old relationship, recreate with chosen type/endpoints and preserved properties, then delete the old one | Only replacement remains after commit; failed replacement leaves old relationship intact after rollback. |
| M09 | Constraint violation | Attempt to create another Component with `key:'a'` | Error is available to the UI; no unintended extra node. |
| M10 | Commit/rollback | Reuse T04 with a dependent node/edge operation | Atomic visibility on commit; no persisted partial edit after rollback. |
| M11 | Read-only access | Use N02's read-only local server and attempt one mutation | Write is rejected by the store, not merely by disabled UI controls. |
| M12 | Persistence | Close the writable local instance after a successful mutation, reopen and query the result | Committed changes are retained. |

For M03/M04, test both node and relationship property handling. Use parameters for property values and property maps. Establish whether dynamic labels, relationship types and property names are supported by the pinned dialect; use documented dynamic syntax where available. Otherwise demonstrate safe identifier quoting, including an embedded backtick, for a user-selected identifier. Do not concatenate arbitrary unescaped input into Cypher. No universal Cypher generator is needed.

For M08, confirm replacement identity is returned to the caller; it need not match the deleted relationship. If transactional replacement is unavailable, defer type/endpoint changes rather than offer a non-atomic operation as atomic. For M11, distinguish local store read-only enforcement from a remote server's own permissions; a client checkbox does not restrict another client's writes or override server credentials.

**Pass:** The selected transport supports the operations needed for ordinary interactive node and relationship editing, with correct addressing, typed parameters and usable errors. Record operation-specific limitations. This suite is not an implementation of undo, concurrent editing conflict resolution or a production graphical editor.

## 10. Visualisation persistence and ontology experiments (V4 and V5)

Use the disposable ontology fixture and independent writable database copies. Enable the preview at database-open time. Call ontology procedures using the namespace supported by the documented API; do not assume `system_ontologies` is a queryable data namespace. Execute `set`, `apply` and `drop` as separate auto-commit operations where required. Never assume that saving a document automatically applies its schema.

### S01 — Native sidecar access

Create `fixture.rl.relateviz.json` beside a closed fixture and run `relateviz fixture.rl`. Retrieve the adjacent style file through a narrowly scoped native endpoint. Update a value and confirm only the selected JSON file changes; the style operation must not execute a database mutation. Repeat with the database opened using `--read-only`, with an explicit `--ui-format other.json`, and with a directory-based store's adjacent sidecar. Demonstrate explicit sidecar use for a proxied remote URL as well.

Check missing configuration (reported as absent, not created at startup), malformed JSON and an unwritable sidecar. Preserve the original file on a failed load/save rather than silently replacing it. An explicitly selected new file is a selected destination; it need not be created until a save is requested. Use simple safe file replacement where practical. Do not expose arbitrary filesystem paths through the native API.

**Pass:** Local adjacent and explicitly selected configurations can be read and written without database writes. Any file access limitation is reported. Sidecars are a first-class supported mechanism.

### S02 — Browser-only configuration

Serve the test page independently. Load the styles fixture via a browser file picker, change a value in memory and export it as JSON using ordinary browser download/file mechanisms. Reload the exported file and compare the parsed values. Do not rely on automatic access to adjacent filesystem paths in a static deployment.

**Pass:** Configuration import/export and in-memory use require no native server. Native sidecar automation is optional in this mode.

### O01 — Ontology availability and metadata round trip

On a store with no ontology, retrieve it and verify the absent state. Store the full JSON fixture by passing its serialized document as a string parameter:

```cypher
CALL db.ontology.set($document);
CALL db.ontology.get('json') YIELD ontology RETURN ontology;
```

Pass `$document` as a string, not a map. Parse the returned document according to its actual format (the `json` request may return stored text). Compare semantic contents rather than whitespace or key order. Verify model, node and relationship custom extensions, nested values and unrelated `other_tool` metadata. Verify descriptions, node definitions and relationship endpoint references survive as well.

Repeat after closing and reopening the file store with the ontology preview enabled. Test through each retained network transport and confirm the same stored document can be consumed. A preview-disabled remote server should be recognised as lacking this capability, not treated as an empty ontology.

**Pass:** Custom namespaced metadata can be stored and retrieved without losing unrelated content, and persists across reopen. If it cannot, sidecars and memory remain viable for V4.

### O02 — Metadata-only updates and persistence choice

Record the current graph type and relevant constraints before storing or updating presentation metadata. Retrieve the existing ontology, change only the `relateviz` colour, and set the resulting document. Verify that other ontology fields are preserved and that the enforced graph type and constraints are unchanged. Do not invoke `db.ontology.apply()` as part of a style save. Check whether a minimal valid ontology containing only model-level custom metadata is accepted; use a separate fixture and capture the actual minimum requirements. Check preservation of a YAML-origin document semantically if the selected format/parser supports it. Do not rewrite an unparseable or unsupported document.

Using simple test buttons or a small decision function, exercise these configuration selection cases. The production styling UI is not required:

| Initial state | Expected action when changing presentation |
| --- | --- |
| Explicit `--ui-format` destination | Use that sidecar for saving; do not modify ontology. |
| Existing automatically discovered sidecar | Use the active sidecar; do not modify ontology. |
| No active sidecar, existing RelateViz ontology configuration, writable database | Update the existing ontology metadata only. |
| Existing ontology but no RelateViz metadata | Ask for a persistence destination before creating a configuration. If ontology selected, preserve existing ontology. |
| Neither configuration nor ontology exists | Offer sidecar, ontology if supported, or memory. No persistent write before user choice. |
| Active ontology configuration, database read-only | Offer sidecar or memory; do not attempt ontology write. |
| Direct remote/static connection without native file access | Offer available ontology storage and memory; use import/export instead of automatic sidecar filesystem writes. |
| User chooses memory or cancels persistence selection | No sidecar or ontology is created or modified. In-memory changes may be retained for the session. |

Where both an automatically discovered sidecar and embedded configuration exist, the active sidecar takes precedence, as specified in PROJECT.md. Make the chosen source apparent; do not merge unrelated styles or silently switch saving destinations. A writable database with no existing RelateViz configuration is not a reason to create one implicitly.

**Pass:** Presentation metadata updates do not change enforcement or unexpectedly create persistent configuration. Determine whether ontology-only storage is available when no ontology exists. If a metadata-only document is not accepted, omit that destination for such a database rather than silently synthesise an ontology from observed graph data.

### O03 — Apply a compatible ontology

On a fresh fixture, store the ontology document and record `SHOW CURRENT GRAPH TYPE`, `SHOW CURRENT GRAPH TYPE AS GRAPH`, `SHOW CONSTRAINTS YIELD *` and `SHOW INDEXES YIELD *`. Apply it:

```cypher
CALL db.ontology.apply();
SHOW CURRENT GRAPH TYPE;
SHOW CURRENT GRAPH TYPE AS GRAPH;
SHOW CONSTRAINTS YIELD *;
SHOW INDEXES YIELD *;
```

Check that the graph type contains the expected declared node/relationship definitions and that the enforceable key, property and endpoint requirements are represented. Attempt one incompatible mutation, such as creating a Component without its required name, and confirm rejection. Retrieve the ontology again and compare metadata with the original. Record what happened to independently created indexes and constraints; do not assume every ontology field becomes a constraint or that graph types are closed to undeclared labels.

**Pass:** The browser can store and explicitly apply an ontology and retrieve the resulting enforced schema. Presentation metadata survives application. If an individual metadata operation fails, report its effect separately from schema editing viability.

### O04 — Failed application and validation preview

Starting with the successfully applied graph type from O03, build a syntactically valid but incompatible ontology, for example by adding a required property that existing Component nodes lack. Record the current graph type, stored ontology, relevant constraints and baseline node/edge counts. Store the proposed document, then attempt `db.ontology.apply()`.

Record which operation fails, the returned error, whether the previously enforced graph type remains in place, whether the stored document changed and whether graph data changed. `set` and `apply` are separate operations; a successful set followed by a failed apply can leave stored intent different from enforcement. Do not hide that state or claim they can be made atomic without testing it.

Also submit a structurally invalid ontology in a separate test and inspect the validation error. Investigate documented non-destructive validation options for ontology documents and graph types. If an upstream dry-run/validation interface exists, demonstrate it; otherwise record that none was found. Do not implement a schema validation engine or automated backup-and-restore machinery. Applying to a closed-store copy or freshly recreated fixture is an acceptable experiment when no dry run exists, not a requirement to automate cloning in V5.

**Pass:** Errors and state transitions are understood well enough to distinguish saved definitions from applied enforcement, including the failure case. Lack of a non-destructive validation operation is a V5 UX constraint, not automatically a blocker.

### O05 — Direct graph type modification

Use a fresh database copy to test supported graph type clauses independently of ontology editing. Start from a simple type and then add, redefine and drop a test element type. Example statements (verify against the pinned Cypher reference):

```cypher
ALTER CURRENT GRAPH TYPE SET { (:Component => {key :: STRING NOT NULL}) };
ALTER CURRENT GRAPH TYPE ADD { (:Temporary => {name :: STRING}) };
ALTER CURRENT GRAPH TYPE ALTER { (:Temporary => {name :: STRING, rank :: INTEGER}) };
ALTER CURRENT GRAPH TYPE DROP { (:Temporary =>) };
```

After each operation retrieve the current type and constraints; inspect the graph representation as appropriate. Also exercise adding or modifying a relationship element type using the documented endpoint declaration syntax, and removing it where supported. For example:

```cypher
ALTER CURRENT GRAPH TYPE ADD {
  (:Location =>),
  (:Component =>)-[:LOCATED_AT => {mode :: STRING}]->(:Location =>)
};
```

Keep individual operations separate if required by the pinned API. Test an incompatible graph type change against existing fixture data and capture the result. If a stored ontology already exists, retrieve it before and after a direct type change to establish whether it is updated independently. Record any loss of information when converting graph type representations to ontology definitions; do not implement a comprehensive conversion system in Phase 0.

**Pass:** The selected transport can inspect and manipulate declared graph element types, and the relationship between direct schema changes and the stored ontology is understood.

### O06 — Indexes and constraints

Through the browser client, create a named index and a named constraint on the fixture or a temporary label; retrieve them with `SHOW INDEXES YIELD *` and `SHOW CONSTRAINTS YIELD *`, then drop the same named objects. Verify the reported names, targets and property definitions. For example:

```cypher
CREATE INDEX phase0_extra_index FOR (n:Component) ON (n.name);
CREATE CONSTRAINT phase0_extra_constraint FOR (n:Location) REQUIRE n.key IS UNIQUE;
SHOW INDEXES YIELD *;
SHOW CONSTRAINTS YIELD *;
DROP INDEX phase0_extra_index;
DROP CONSTRAINT phase0_extra_constraint;
```

Record which index/constraint types the pinned release exposes through its metadata; exhaustive index-type coverage is not required. Observe how applying or modifying a graph type interacts with independently created definitions (reuse O03/O05 evidence).

**Pass:** Basic schema DDL and metadata retrieval are accessible through the application interface. Document unavailable operations individually rather than treating all schema editing as unavailable.

### O07 — Drop ontology and independently manage schema

On a fixture where an ontology has been successfully applied, record the stored document, current graph type, constraints and graph counts. Execute `CALL db.ontology.drop()` and retrieve the same metadata again. Confirm the documented distinction between dropping the document and removing its applied graph type; check that data remains unchanged. Exercise replacing an existing ontology document without applying it and observe the same distinction.

**Pass:** The ontology lifecycle is accessible and the application can explain what changes and what remains in place when deleting or replacing a document. No implicit schema deletion or reapplication is introduced by RelateViz.

## 11. Coverage, priorities and stopping rules

The experiments are intended to cover the requirements in PROJECT.md, not establish full production quality. Record all findings, but prioritise architectural blockers before later-version details.

| Priority | Experiments | Purpose |
| --- | --- | --- |
| Core | T01/T02 (at least one), T03, N01–N04, D01–D13, G01–G05 | Prove native/browser integration, usable discovery, graph identity and minimal rendering. |
| Core architecture/UX | N06–N09, L01–L03 | Establish proxy, standalone application, single-port remote use and lifecycle; optional parts can be deferred explicitly. |
| V3 feasibility | T04, M01–M12 | Demonstrate safe graph editing through supported interfaces. |
| V4 feasibility | S01–S02, O01–O02 | Demonstrate first-class sidecars and determine embedded metadata viability. |
| V5 feasibility | O03–O07 | Establish ontology and graph type editing capabilities and failure semantics. |
| Optional transport expansion | N05, the second direct transport, N07 and optional embedded Bolt/WebSocket routing | Determine whether added connectivity is worth the implementation cost. |

A test appearing in more than one category need only be executed once per required context. If one transport is clearly unsuitable, stop testing later functionality against it, record why, and continue with the viable transport. Do not spend Phase 0 writing extensive workarounds merely to obtain a green test result. For a documented operation that fails, reproduce it with the smallest upstream client or CLI example if practical, record the discrepancy and determine whether it requires an upstream fix. Use a fresh fixture and rerun only the affected tests after a dependency update.

## 12. Exit criteria

Phase 0 can conclude when the core end-to-end prototype is working and the architectural and later-version feasibility findings are recorded. It does not require all optional modes or features to pass. A failed test is only resolved when its consequences and disposition are understood.

### Project continuation

Before investing in V2, establish that an independently built executable can open a local Relate store, serve a browser UI and permit authenticated queries through at least one viable transport. The browser must be able to retrieve graph entities, address them reliably within a session, discover enough graph structure for generic exploration and render a small physics-driven graph from actual results. The native process must release its database resources when it exits. A failure of these essential capabilities blocks proceeding with the proposed architecture until it is corrected or a viable alternative is agreed.

Single-port hosting is a significant requirement. If it cannot be achieved using the upstream server or a small reverse proxy, identify an acceptable alternative and its remote-development consequences before starting production V2. The VS Code workflow must be tested in a real environment where available; if blocked by environment access, report the outstanding manual check explicitly. Do not describe it as verified on the basis of source documentation alone.

### Limitations that do not automatically block V2

- If one transport is incompatible or excessively costly, use the other. If Bolt WebSocket proxying fails, retain single-port HTTP and direct Bolt or separate listeners where supported. If remote proxying or optional listeners fail, restrict the affected mode rather than discarding local exploration.
- If ordinary database mutations or reliable mutation addressing fail, reduce or defer V3. If network writes in general are unavailable, embedded styling in V4 and writable schema/ontology operations in V5 are also affected. Browser-side styling and sidecar persistence remain viable.
- If custom ontology metadata cannot be preserved safely or is unavailable on a server, V4 uses sidecars and in-memory configurations. Failure to create a metadata-only ontology removes that destination for databases without an ontology, not existing ontology-backed styling if the latter works.
- If ontology editing, application or individual graph type/index/constraint operations are unavailable, V5 is limited to available operations or deferred. Absence of a dry run is not by itself a blocker: the editor can make destructive operations explicit and advise the user to back up the closed database before proceeding.
- If a particular typed property cannot be represented or written losslessly, disclose that limitation and prevent incorrect edits to that value. Do not silently corrupt data to achieve transport parity.

Do not release a native hosting or proxy mode with an unresolved material security exposure. Record feature exclusions and unresolved findings rather than implementing speculative frameworks or making unsupported compatibility claims.

## 13. Final deliverables and results format

Phase 0 is an implementation and investigation task. A design document alone is not completion. Deliver:

1. Source code for the minimal native executable and static browser application, with pinned dependencies and required licence/notice information.
2. Fixture creation instructions and small repeatable integration checks, including representative raw query responses and normalised graph values.
3. A concise `README.md` with build/run instructions, test commands, manual browser/SSH checks and required environment settings.
4. `RESULTS.md` with outcomes, evidence, known limits, unresolved questions and a recommendation for the V2 implementation.

For each test or subcase, record its ID, transport/mode, observed result and relevant evidence. Use a compact table or short entries; no need to create a separate report for every query.

```text
Test: G02
Mode: direct HTTP / direct Bolt / embedded or proxy (specify)
Status: PASS | FAIL | BLOCKED | NOT RUN
Evidence: actual returned identity and successful/failed follow-up lookup
Finding: implications for shared graph representation and V3 addressing
Disposition: retain / defer / upstream issue / architecture blocker
```

Conclude `RESULTS.md` with the tested versions/platforms, the selected hosting and single-port mechanism, supported direct and proxied transports, approximate size and complexity of transport-specific code, graph identity/value handling strategy, viable persistence mechanisms, confirmed V3–V5 constraints and an explicit recommendation to proceed, proceed with limitations, or resolve blockers first.

Do not modify PROJECT.md to incorporate experimental findings automatically. Report any required specification changes for review. If a separate FEATURES.md is introduced later, use these results to inform its feature requirements rather than adding production feature specifications to the Phase 0 harness.

## 14. Reference material

Use the documentation and source corresponding to the pinned Relate revision; the URLs below are starting points and may describe newer revisions by the time the experiments run.

- Relate source: <https://github.com/relatedb/relate> (inspect CLI hosting and server crates for public embedding entry points).
- Rust API: <https://relatedb.ai/docs/reference/api/rust/>
- CLI hosting: <https://relatedb.ai/docs/reference/cli/serve/>
- HTTP API, request/response types and transactions: <https://relatedb.ai/docs/reference/server/http/>
- Bolt protocol and WebSocket origin settings: <https://relatedb.ai/docs/reference/server/bolt/>
- Procedures and ontology calls: <https://relatedb.ai/docs/reference/cypher/procedures/>
- Schema clauses and discovery: <https://relatedb.ai/docs/reference/cypher/schema-clauses/>
- Ontology guide: <https://relatedb.ai/docs/guides/cypher/ontology/>
- Ontology Graph Spec 1.1.0 schema: <https://neo4j.com/docs/ontology-graph-spec/1.1.0/schema.json>
- Ontology extensions: <https://neo4j.com/docs/ontology-graph-spec/format/reference/extensions/>
- Neo4j JavaScript driver: <https://github.com/neo4j/neo4j-javascript-driver>
- VS Code Remote SSH and port forwarding: <https://code.visualstudio.com/docs/remote/ssh>
- VS Code 1.52 remote browser support: <https://code.visualstudio.com/updates/v1_52>
- Apache License 2.0: <https://www.apache.org/licenses/LICENSE-2.0>

All queries and expected outcomes in this plan are proposed experiments, not executed results. The Phase 0 implementation must confirm them against the selected revision and capture any deviations in RESULTS.md.
