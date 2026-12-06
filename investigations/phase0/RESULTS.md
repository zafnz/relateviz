# Phase 0 results

Test IDs and pass criteria are defined in [PHASE0.md](PHASE0.md). Every
automated result below comes from `scripts/browser-checks.js` (see
[README.md](README.md)). Each run writes the full evidence for each scenario
to `evidence/<scenario>.json`, which is not committed; the entries below quote
what matters. Last full run: 302 checks passed, 1 documented
limitation, 0 failed.

## Tested versions and platform

| Item | Version |
| --- | --- |
| Relate engine and server crates | Git `2e1b4ad81adb06a7d248f861cfc788a4fb9dfc68` (tag v1.5.0) |
| Reference Relate CLI | v1.5.0 `relate-linux-arm64`, release signature and SHA256 verified |
| Rust toolchain | see `rust-toolchain.toml` |
| Node.js (development only) | v26.14.0 |
| Bolt driver | `neo4j-driver` 5.28.3 (browser build in `web/`; Node build for native checks) |
| Force layout | `d3-force` 3.0.0 with `d3-dispatch`, `d3-quadtree`, `d3-timer` (browser builds in `web/`) |
| Browser | Chromium headless shell 159.0.8154.6, driven by Playwright 1.65.2 (throwaway install, not a project dependency) |
| Platform | Linux aarch64, VS Code Dev Containers on a macOS host (Docker Desktop) |

No other platform was tested. No Windows or macOS native build was made.

## Summary

| Test | Mode | Status | Disposition |
| --- | --- | --- | --- |
| T01 | direct HTTP | PASS | retain |
| T02 | direct Bolt | PASS | retain |
| T03 | direct and embedded, both transports | PASS | retain both transports |
| T04 | direct, embedded and proxied, both transports | PASS, except direct cross-origin HTTP rollback (documented limitation) | retain; upstream question |
| N01 | embedded | PASS (development platform only) | retain |
| N02 | embedded | PASS | retain |
| N03 | embedded | PASS | retain |
| N04 | embedded | PASS | retain |
| N05 | embedded, extra listeners | PASS | retain as optional |
| N06 | remote HTTP proxy | PASS | retain |
| N07 | remote Bolt proxy | PASS | retain |
| N08 | no database argument; generic static server | PASS | retain |
| N09 | embedded | PASS | retain; plan change proposed |
| L01 | development container | PASS (Linux only) | retain |
| L02 | VS Code Dev Containers | PASS for Dev Containers launch, forwarding, query and exit; port remapping, Remote SSH and explicit SSH tunnel not exercised | manual check outstanding for remapping |
| L03 | embedded | PASS | retain |
| D01–D13 | direct, embedded and proxied, both transports; empty store | PASS | retain |
| G01–G04 | direct and embedded, both transports | PASS | retain |
| G05 | embedded | PASS | retain (disposable) |
| M01–M12 | embedded, both transports (M01, M02, M10 also proxied) | PASS | retain |
| S01, S02 | native sidecar; static page | PASS | retain |
| O01–O07 | embedded with ontology preview, both transports | PASS | retain, with V5 constraints |

## Transports (T01–T04)

```text
Test: T01
Mode: direct HTTP, page on a generic static server (127.0.0.1:8000),
  reference `relate serve` on 127.0.0.1:7474
Status: PASS
Evidence: Chromium ran a parameterised scalar query, a graph query returning
  nodes and a relationship, and a write plus cleanup with `fetch`, typed
  request and response encoding (`application/vnd.neo4j.query`). CORS needs
  no server configuration for loopback pages: the preflight from
  http://127.0.0.1:8000 answers 204 with `access-control-allow-origin` echoed
  and `Authorization, Content-Type` allowed; a POST from http://example.com
  answers 403. Graph values arrive as
  {"$type":"Node","_value":{"_element_id":"4:rl-id:n1","_labels":[...],
  "_properties":{...}}} and relationships carry `_start_node_element_id`
  and `_end_node_element_id`. Writes return a `counters` object. The page's
  network log contains only the static server, the database and T04's
  deliberately unreachable port 9.
Finding: direct browser HTTP works out of the box from loopback origins.
  Other origins need the server's `--origin` setting.
Disposition: retain.
```

```text
Test: T02
Mode: direct Bolt, same static page, reference server on bolt://127.0.0.1:7687
Status: PASS
Evidence: the driver's browser build ran the same checks over
  `ws://127.0.0.1:7687/`. No driver configuration beyond URL and basic
  credentials. The upstream WebSocket upgrade accepts loopback origins and
  answers 403 for http://example.com.
Finding: no native Bolt client is needed in the browser. The driver always
  opens the WebSocket at the root path of host:port and has no option for
  another path.
Disposition: retain.
```

```text
Test: T03
Mode: direct HTTP and direct Bolt against the reference server (static page),
  and both transports through the embedded single port
Status: PASS
Evidence: the "Compare HTTP and Bolt" check runs sixteen statements through
  both adapters and compares the shared representation (rows as a multiset):
  the G01 queries, the G02 identity query, typed values including a zoned
  datetime, local types and a sub-second duration, a parameter round trip
  (BigInt above 2^53, Float, list and map), and the discovery statements
  (labels, node and relationship type properties, indexes, constraints,
  graph type). All match in both modes. Differences found on the way were
  fixed once in the shared code, not per transport: the driver writes Time
  as `03:04:05.123000000+01:00` where HTTP writes `03:04:05.123+01:00`; the
  HTTP encoder had sent the JavaScript number 1 as Integer where the driver
  sends every Number as Float; and `SHOW INDEXES YIELD *` includes a
  `trackedSince` timestamp that changes between calls.
Finding: one shared representation covers both transports.
  - Values: Integer is BigInt everywhere and Number means Float, for results
    and for parameters, so 9007199254740993 survives and Integer/Float stay
    distinct. Temporal values are kept as typed text with trailing zeros of
    fractional seconds removed. Durations are months, days, seconds and
    nanoseconds; points are SRID and coordinates; byte arrays are Base64.
  - Identity: both transports return the same element ID strings
    (`4:rl-id:n0`, `5:rl-id:r0`). See G02.
  - Paths: HTTP sends an alternating node/relationship list, the driver sends
    start plus segments; both normalise to nodes and relationships with
    start/end IDs, which keep direction.
  - Errors (documented upstream, not a discrepancy): HTTP `errors[].code`
    holds a GQLSTATUS-style code (42N06 syntax, 42N18 read-only, 42NFF
    authentication, but 42000 for most other engine errors, including a
    constraint violation); Bolt reports `Neo.ClientError...` codes, and the
    driver fills `gqlStatus` with 50N42 because Relate speaks Bolt 4.4 and
    5.4 only. Over HTTP, a constraint violation can only be recognised from
    the message text. The shared layer classifies every failure as
    transport, authentication or database and keeps the message.
  - Field names for an empty Bolt result come from `result.keys()`.
  Transport-specific code in web/lib.js: HTTP about 130 lines (adapter with
  explicit transactions, typed parameter encoder, value decoder with
  duration and point parsers), Bolt about 120 lines (adapter, value encoder
  and decoder). Everything else, including graph extraction and every
  suite, is shared.
Disposition: retain both transports.
```

```text
Test: T04
Mode: direct (static page), embedded single port and remote proxies; HTTP
  and Bolt
Status: PASS, except one documented limitation: explicit rollback over
  direct cross-origin HTTP
Evidence: commit (count 1 inside, 0 outside before commit, 1 after),
  rollback (1 inside, 0 after), bad credentials (HTTP 401 `42NFF`; Bolt
  `Neo.ClientError.Security.Unauthorized`), unreachable server (transport
  error), invalid Cypher (HTTP 400 `42N06` with position), constraint
  violation (HTTP 400 `42000`), empty result (field names kept, no rows).
  All classified the same way on both transports. In the direct static page,
  `DELETE /db/neo4j/query/v2/tx/{id}` fails in the browser ("Failed to
  fetch"): the preflight answers `Access-Control-Allow-Methods: GET, POST,
  OPTIONS`. Reproduced with curl (OPTIONS with
  `Access-Control-Request-Method: DELETE` from http://127.0.0.1:8000
  answers 204 with the same three methods). Rollback works through the
  front server, where requests are same-origin.
Finding: the behaviour matches Relate's HTTP specification, which documents
  that preflight method list, yet the same specification describes a
  browser-guarded `DELETE` rollback, so a cross-origin page can begin a
  transaction it cannot roll back. The open transaction then stays until
  its idle expiry (60 s by default) and, if it wrote, may hold the single
  writer meanwhile. Commit works because it is a POST. Bolt is unaffected.
Disposition: upstream question (add DELETE to the preflight). Until then,
  direct HTTP mode should avoid explicit transactions, or prefer Bolt for
  them; proxied modes are unaffected.
```

## Native executable, hosting and proxy (N01–N09)

```text
Test: N01
Mode: embedded
Status: PASS (development platform only)
Evidence: investigations/phase0/Cargo.toml depends on relate, relate-http,
  relate-bolt, relate-auth and relate-serve as Git dependencies pinned to one
  revision.
  The engine is on crates.io but the server crates are `publish = false`, so
  all five come from Git to keep a single `relate` crate in the graph. No
  features, patches or link configuration were needed. The page, its
  scripts, the fixtures it loads and the vendored driver and d3 builds are
  compiled in with `include_bytes!`. The binary was copied to an empty
  directory with only a fixture store and run under `env -i
  PATH=/nonexistent` (no Node, no `relate`, no frontend files); every asset
  was served with the right content type and the browser checks passed.
  Runtime libraries: libc, libm, libgcc_s and the dynamic loader. Debug
  binary 543 MB; release build 41.7 MB, 30.4 MB stripped (measured before
  the later, small, asset additions).
Finding: no upstream changes needed. Portability beyond glibc Linux aarch64
  is untested.
Disposition: retain.
```

```text
Test: N02
Mode: embedded
Status: PASS
Evidence: an existing .rl file and an existing directory store open
  read-write, return the six fixture nodes and accept a write. `:memory:`
  opens empty and writable. `--read-only` reports read-only in the session
  and a write through the network interface fails in the store with
  `42N18 WriteOnReadOnlyAccessDatabase`. `new.rl --create` gives an empty
  writable store that exists after exit and that the reference CLI reopens.
  Refused, each with exit 2 and a one-line reason: a missing path without
  `--create` (nothing created), `--create` on an existing path ("never
  overwrites"), `--read-only --create` (argument conflict), an unsupported
  URL scheme, and a store held by the reference server or by another
  relateviz ("storage locked: <path>"). While relateviz holds a store, the
  reference CLI exits 5 (locked). After SIGINT the store reopened 9 ms later
  with all six nodes.
Finding: `--read-only` also needs the store lock: a read-only open beside a
  running writer is refused. Relate's `relate serve --read-only=snapshot|live`
  serves beside a writer, but that mode was not explored for embedding.
Disposition: retain. Read-only beside a writer is a candidate for later.
```

```text
Test: N03
Mode: embedded, HTTP and Bolt listeners in one process
Status: PASS
Evidence: one `Arc<relate::Database>` opened with `Database::open_with`, passed
  to `relate_http::serve` and `relate_bolt::serve_listener_with_cap` on
  separate threads, the same wiring as `relate serve` (relate-cli
  `serve_cmd/spawn.rs`). A node created over HTTP was read over Bolt; a node
  created over Bolt and both temporary nodes were then read and deleted over
  HTTP. While running, the reference CLI refused to open the store
  (`storage locked`, exit 5). After SIGTERM the store reopened immediately with
  the baseline six nodes.
Finding: public Rust interfaces used: `relate::{Database, OpenOptions,
  OpenMode, PreviewFeatures}`, `relate_http::{serve, HttpConfig}`,
  `relate_auth::AuthConfig`, `relate_serve::ConnectionCap`,
  `relate_bolt::{serve_listener_with_cap,
  transport::Transport::loopback_embedded, websocket::WsConfig::resolve,
  protocol::ConnConfig}`. Both serve loops diverge and have no shutdown
  handle; shutdown is process exit, which releases the store lock (L03).
Disposition: retain.
```

```text
Test: N04
Mode: embedded, `relateviz fixture.rl --ui 8080`
Status: PASS
Evidence: the HTTP extension API cannot serve the frontend: its `Reply` body
  is always a JSON object. A small hyper/tokio front server owns the public
  port. It serves the bundled assets and the `/relateviz/` endpoints,
  forwards `/db/...` to a private loopback HTTP Query API listener, and
  forwards any WebSocket upgrade to a private loopback Bolt listener,
  copying bytes after both sides switch protocols. Browser network log:
  every request (assets, session, heartbeat, POST /db/neo4j/query/v2,
  WS /) used the page's origin. Repeated through a plain TCP forward on
  18080 opened as http://localhost:18080/: all requests used that origin
  and both transports and an explicit HTTP transaction (begin, read inside,
  DELETE rollback, read after) passed unchanged.
Finding: one public port carries UI, HTTP and Bolt. The page derives every
  endpoint from `window.location`, never from the upstream discovery
  document, so remapped ports need nothing extra. The front server removes
  `Origin` before forwarding (upstream treats requests without `Origin` as
  non-browser clients) after its own origin and host checks (N09). The UI
  owns `GET /`, so the upstream discovery document is not exposed on the
  public port. This also covers the optional embedded Bolt-over-WebSocket
  routing experiment.
Disposition: retain.
```

```text
Test: N05
Mode: `relateviz fixture.rl --ui 8093 --http 9090 --bolt 1010 --keep-alive`
Status: PASS
Evidence: printed `HTTP Query API listener: http://127.0.0.1:9090/`,
  `Bolt listener: bolt://127.0.0.1:1010` and the generated credentials
  (`relateviz` / random) before the UI URL. A node written with plain
  `fetch` on 9090 was read with the Node `neo4j-driver` on 1010 and through
  the UI port: one database. With `--read-only`, a write on the extra HTTP
  listener is refused (42N18). An occupied extra port or UI port exits 2
  with "cannot bind 127.0.0.1:9090: Address already in use". Port 1010 bound
  without privileges because the container sets
  `net.ipv4.ip_unprivileged_port_start=0`; on a normal Linux host a port
  below 1024 needs privileges, and the error would be reported the same way.
Finding: extra listeners share the single database instance and access
  mode and are not needed by the UI. Without `--keep-alive`, the process
  still exits after the last tab closes, even with extra listeners (L03).
Disposition: retain as optional.
```

```text
Test: N06
Mode: `relateviz http://127.0.0.1:7474/` proxying the reference server
Status: PASS
Evidence: discovery, T04 and M01, M02 and M10 passed through the proxy. Every
  browser request went to the relateviz origin (apart from T04's deliberate
  port 9). Bolt is not offered in this mode (the WebSocket upgrade is
  refused). An upstream that is down gives a transport error naming the
  target ("cannot reach 127.0.0.1:7499: Connection refused"), marked by a
  proxy header so it is not mistaken for a database error.
Finding: the proxy forwards only `/db/...` to the one target given on the
  command line and requires the session token, so it is not an open proxy.
  The database's own credentials are entered in the page and passed
  through.
Disposition: retain.
```

```text
Test: N07
Mode: `relateviz bolt://127.0.0.1:7687` proxying the reference server
Status: PASS
Evidence: discovery, T04 and M01, M02 and M10 passed over the proxied
  WebSocket. All requests used the relateviz origin. HTTP is not offered in
  this mode (`/db/` answers 404).
Finding: the front server connects to the remote Bolt port and relays the
  WebSocket bytes; the remote server must accept Bolt over WebSocket, which
  `relate serve` does on its Bolt port. TLS targets (`bolt+s://`,
  `https://`) were not tested.
Disposition: retain.
```

```text
Test: N08
Mode: `relateviz` without arguments; the page on a generic static server
Status: PASS
Evidence: without arguments the page reports "no database selected", lets
  the user enter a server URL, and queries the reference server directly
  over HTTP and Bolt (6 nodes each); the `/db/` proxy answers 404 in this
  mode. The same page served by a plain static file server reports "Static
  page: direct connection only; native features unavailable" and queries
  the server directly.
Finding: one page serves native and static deployments; it detects the
  native host through the session endpoint.
Disposition: retain.
```

```text
Test: N09
Mode: embedded, `relateviz fixture.rl --ui 8091`
Status: PASS
Evidence: the session, configuration and `/db/` endpoints answer 401
  without the token or with a wrong one. A request with the right token but
  a foreign `Origin` answers 403, as does a WebSocket upgrade from a foreign
  origin. Requests that simulate DNS rebinding (`Host` and `Origin` both
  `evil.example:8091`) answer 403 for HTTP and for the WebSocket upgrade,
  while `localhost:8091` upgrades. A sidecar path in the query string is
  ignored. Static assets are public. An intruder page on another origin
  could not create a node. All listeners bind 127.0.0.1. The token appears
  once in the process output (the printed URL) and the address bar no longer
  contains it after the page loads.
Finding: the WebSocket upgrade cannot carry the session header, so for Bolt
  the front server relies on the `Host` allowlist (loopback names and the
  `--host` address) and on database authentication: a local store gets a
  random per-run password that only the token-protected session endpoint
  returns. Before the allowlist was added, a rebinding page could reach the
  Bolt login. See the proposed plan changes below.
Disposition: retain; plan change proposed.
```

## CLI, browser launch and lifecycle (L01–L03)

```text
Test: L01
Mode: development container (Linux)
Status: PASS (Linux only; macOS `open` and Windows `rundll32` fallbacks are
  implemented but untested)
Evidence: with a recording `$BROWSER` script, the URL printed on stdout
  reached the script intact, with and without a database argument, and was
  printed before the launch attempt. A `$BROWSER` list (`/nonexistent:script`)
  falls through to the next entry. An entry with `%s` is split on spaces and
  `%s` replaced (`script --new-window %s`). A launcher that exits non-zero
  within 2 s is reported ("Could not open a browser (...); open the URL
  above manually") and the printed URL keeps working; a launcher still
  running after 2 s counts as success. With `$BROWSER` unset, `xdg-open` is
  used; without it the failure is reported. `--no-browser` does not call the
  launcher. With the real VS Code helper (`$BROWSER` set by VS Code to its
  `browser.sh`), a tab opened in the local browser on the host and connected
  (see L02).
Finding: no shell evaluation is needed for the common conventions.
Disposition: retain.
```

```text
Test: L02
Mode: VS Code Dev Containers (macOS host, Linux container)
Status: PASS for the Dev Containers `$BROWSER` workflow. Not exercised: a
  VS Code remapped local port, VS Code Remote SSH (no Remote SSH host), and
  an explicit `ssh -L` tunnel (no SSH server reachable from the container).
Evidence: in the VS Code integrated terminal, `relateviz fixture.rl --ui
  7000 --startup-grace 30` with VS Code's own `$BROWSER` helper opened a tab
  in the browser on the macOS host. A packet capture on the container's
  loopback showed the requests arriving through VS Code's automatic port
  forwarding from that browser (`User-Agent: ... Macintosh ...`, `Host:
  127.0.0.1:7000`): the page and every script, `/relateviz/session` and the
  heartbeat with the session header, and a `POST /db/neo4j/query/v2` when the
  developer ran the graph query in the tab, which rendered. Every response
  was 200 apart from `/favicon.ico` (404). The process outlived its startup
  grace while the tab was open and exited 15 s after the tab was closed. An
  earlier run on port 8096 behaved the same, and after Ctrl-C the tab showed
  its disconnected state. VS Code kept the same local port (7000), so no
  remapping happened; remapping was shown only with a TCP forward inside the
  container (N04, L03).
Finding: the `$BROWSER` workflow needs no application-specific integration.
  Remote SSH uses the same helper and forwarding mechanism but is not
  verified.
Disposition: retain. Manual check outstanding: a remapped local port (for
  example with the local port already occupied), and Remote SSH or an
  explicit `ssh -L` tunnel where available.
```

```text
Test: L03
Mode: embedded, `--grace 3 --startup-grace 5`
Status: PASS
Evidence: with no tab, the process exits after 5 s ("no browser tab
  connected within 5s of starting"). A second tab of the same browser
  profile, opened without the fragment, uses the stored token and connects.
  Closing one of two tabs keeps the process alive; reloading the last tab
  keeps it alive and the reloaded tab can query. Closing the last tab exits
  after 3.2 s ("no browser tab connected for 3s"). An interruption shorter
  than the grace, through a TCP forward that is closed and reopened, shows
  "connection interrupted, retrying" and then recovers. After Ctrl-C the tab
  shows "DISCONNECTED: the native host has exited or is unreachable". After
  every exit the reference CLI reopens the store. `--keep-alive` keeps
  running with no tab, and a new tab connects to it.
Finding: one streaming heartbeat response per tab is enough to count tabs.
  The grace periods are configurable for testing; production defaults are
  not settled by this test.
Disposition: retain.
```

## Schema discovery (D01–D13)

```text
Test: D01–D13
Mode: direct, embedded and remote proxy; HTTP and Bolt; baseline fixture
  and empty store
Status: PASS
Evidence (baseline, embedded HTTP; Bolt matches under T03):
  - D01 labels Component, Featured, Location; no label for the unlabelled
    node. D02 CONNECTS_TO, LINKED_TO, LOCATED_AT. D03 includes all seven
    fixture keys.
  - D04 rows per label set (including the empty set) with property types
    such as `STRING NOT NULL` and a `mandatory` flag (observed presence).
    D05 includes optional `weight` on CONNECTS_TO and a row with no property
    for LINKED_TO.
  - D06 `db.schema.visualization(false)` is accepted: one virtual node per
    label with its constraints and indexes, and virtual relationships per
    observed label/type/label combination.
  - D07 `SHOW CURRENT GRAPH TYPE` returns one `specification` text; at
    baseline it contains only the uniqueness constraint. D08 `AS GRAPH`
    returns virtual `NodeLabel` nodes before an ontology is applied and
    `NodeElementType` nodes with property lists afterwards (O03).
  - D09 and D10 list the fixture index and constraint with names, targets
    and properties, plus the two automatic lookup indexes.
  - D11 has three distinguishable states: absent (`null`), a stored document,
    and unavailable when the preview is not enabled (error "preview feature
    'ontology' is not enabled", HTTP code 42000, so recognised by message).
  - D12 label-set counts total six, including the empty set; D13 directed
    endpoint label sets and types total six. A per-label count with
    `UNWIND labels(n)` counts the multi-labelled node under each label and
    the unlabelled node separately.
  - On an empty store every query succeeds with empty results.
Finding: the procedures give enough to populate a generic explorer and keep
  observed structure, the enforced graph type, indexes and constraints, and
  the stored ontology apart.
Disposition: retain.
```

## Graph values, identity and rendering (G01–G05)

```text
Test: G01
Mode: direct and embedded; HTTP and Bolt
Status: PASS
Evidence: across the seven queries the browser extracts six nodes and six
  relationships, deduplicated by element ID. The path query returns two rows
  (two parallel A→B edges) with three distinct relationships. Entities inside
  lists and maps are found. A relationship-only result leaves five endpoints
  unresolved; one `elementId(n) IN $ids` lookup resolves them without
  inventing nodes. The scalar-only result stays a table.
Finding: graph extraction is a generic walk over result values, independent
  of labels and properties.
Disposition: retain.
```

```text
Test: G02
Mode: direct, embedded and reopened store; HTTP and Bolt
Status: PASS
Evidence: node `4:rl-id:n0` and relationship `5:rl-id:r0` match
  `elementId()`; `id()` is 0 for both. Lookups by `elementId(x) = $eid`
  return the same entities, and relationship start/end IDs match the
  returned nodes. After closing and reopening the store the same element IDs
  address the same entities. In one delete/create experiment the new node
  got `n7`, not the deleted `n6`.
Finding: use element IDs, scoped to the database and session, with node
  and relationship lookups kept separate. The experiment cannot prove IDs
  are never reused, so V3 must not rely on IDs across sessions or for undo.
Disposition: retain.
```

```text
Test: G03
Mode: direct and embedded; HTTP and Bolt
Status: PASS, with documented limitations
Evidence: the typed expression query returns 9007199254740993 exactly, and
  dates, datetimes, durations, points, lists and maps decode to the shared
  representation on both transports. Stored properties read back with their
  types. Writing typed values as parameters:
  - Bolt: integers above 2^53, floats, booleans, text, lists, all temporal
    types, durations and 2D and 3D points round-trip.
  - HTTP: the same, except that typed temporal and duration parameters are
    stored as ISO strings (`STRING NOT NULL`). This is documented: the Query
    API folds typed temporal parameters to their ISO text and expects
    Cypher to build the value, for example `date($p)`.
  - The shared `writeExpression` helper sends temporal values as text inside
    `date()`, `localdatetime()`, `datetime()` or `duration({...})`. With it,
    every type above round-trips identically on both transports.
  - Byte arrays: HTTP rejects a `Base64` parameter (documented). Bolt accepts
    one within a statement and returns it, but cannot store it as a property
    (documented: "byte arrays are statement-scoped").
  - A map as a property value is refused with `InvalidPropertyType` on both
    transports.
  A prototype bug found on the way: `Uint8Array` parameters were sent as a
  list of floats, because the driver only packs `Int8Array` as bytes.
Finding: one write path covers both transports. Byte arrays cannot be
  stored, so V3 never needs to edit them; any that appear in results are
  read-only.
Disposition: retain.
```

```text
Test: G04
Mode: direct and embedded; HTTP and Bolt
Status: PASS
Evidence: virtual nodes and relationships from `db.schema.visualization`
  and `SHOW CURRENT GRAPH TYPE AS GRAPH` use IDs such as `4:rl-id:n-1` and
  `5:rl-id:r-4`, which did not match any persistent entity; an
  `elementId(n) = $id` lookup of each finds nothing.
Finding: the ID format is not documented as distinguishing virtual
  entities, so the application marks entities as virtual from the query
  that produced them and keeps them out of data editing.
Disposition: retain.
```

```text
Test: G05
Mode: embedded
Status: PASS
Evidence: one node rendered first; double-clicking it added its neighbour
  and four relationships without a reload (two parallel edges, one opposite
  edge and a self-loop). Loading the whole fixture gave six nodes, including
  the isolated node and the disconnected pair, and six relationships; a node
  was dragged. Of the three edges between one pair, two are drawn curved
  and one straight; the self-loop is a separate curve
  (`evidence/g05-graph.png`). Captions use `name`, else the first label,
  else the element ID.
Finding: d3-force with plain SVG is enough for the disposable view.
Disposition: retain (disposable; not the production renderer).
```

## Graph editing (M01–M12)

```text
Test: M01–M12
Mode: embedded; HTTP and Bolt (M01, M02 and M10 also through both remote
  proxies; M11 and M12 against reopened stores)
Status: PASS
Evidence:
  - M01–M04 by element ID with property maps as parameters: create node and
    relationship (endpoints and direction correct), change and remove
    properties on both, other properties preserved, counters reported.
  - M05 labels, relationship types and property keys work with dynamic
    `$(...)` syntax; backtick quoting with an embedded backtick
    (`Odd``Label Name`) also works.
  - M06 deletes a relationship, endpoints remain. M07 refuses a plain DELETE
    of a connected node ("Cannot delete node with relationships unless
    DETACH"); DETACH DELETE removes it and its relationship.
  - M08 replaces a relationship in one transaction with a new type and
    endpoints, preserving properties; the new ID is returned. A replacement
    that fails part-way (division by zero) leaves the old relationship
    intact.
  - M09 a duplicate key is refused with the constraint name in the message
    and no extra node. M10 a dependent node and relationship are both
    visible after commit and both absent after rollback.
  - M11 a write to a `--read-only` store fails in the store (42N18). M12 a
    committed node is present after closing and reopening.
Finding: ordinary interactive editing needs nothing beyond element IDs,
  parameters, dynamic identifiers and explicit transactions, all shared
  between transports.
Disposition: retain.
```

## Visualisation configuration and ontology (S01, S02, O01–O07)

```text
Test: S01
Mode: native sidecar; embedded (file, directory and read-only stores) and
  remote proxy
Status: PASS
Evidence: a missing adjacent file is reported absent (404) and not created
  at startup. Saving writes only the JSON file; the node count is unchanged,
  also with `--read-only`. A malformed file loads as 422 and a save refuses
  to replace it (409; file kept). An unwritable directory refuses the save
  (409; file kept). A read-only file in a writable directory is also kept:
  the atomic replace (write a temporary file, then rename) needs only
  directory permission, so the host now checks the file's read-only flag
  first. An explicit `--ui-format new.json` is not created until saved. A
  directory store's adjacent file is `<directory>.relateviz.json`. An
  explicit sidecar works for a proxied remote URL. A `path` query parameter
  is ignored: only the configured file is reachable.
Finding: Docker Desktop's bind mount of the workspace ignores permission
  bits, so this check builds its unwritable fixture in a container-local
  directory.
Disposition: retain.
```

```text
Test: S02
Mode: page on a generic static server
Status: PASS
Evidence: the styles fixture loads through the file picker, is changed in
  memory, downloads as JSON, and the downloaded file reloads with the same
  parsed values.
Disposition: retain.
```

```text
Test: O01
Mode: embedded with `--preview ontology`, HTTP and Bolt; reopened store
Status: PASS
Evidence: absent state is `null`. After `db.ontology.set($document)` with the
  fixture as a string, `get('json')` returns the model, node and
  relationship `relateviz` extensions, nested values, `other_tool` metadata,
  descriptions and endpoint references unchanged. The document is stored in
  its canonical form, as documented: the `label` shorthand becomes
  `labels.identifier`, and property `key` and `must_exist` flags become
  named entries under `constraints`. Setting the canonical form again
  changes nothing. The same holds after reopening and through both
  transports. YAML output carries the extensions.
Finding: RelateViz must treat the stored document, not the one it sent, as
  the base for later edits.
Disposition: retain.
```

```text
Test: O02
Mode: embedded with `--preview ontology`, HTTP and Bolt
Status: PASS
Evidence: changing only the `relateviz` colour in the retrieved document and
  setting it leaves every other field, the graph type, constraints, indexes
  and counts unchanged; `apply` is never called. A YAML-origin document is
  preserved semantically. A metadata-only document (schema, version, id and
  model extensions, no nodes) is accepted. The destination decision function
  passed the seven cases in the PHASE0.md table that need a decision; in the
  eighth (the user chooses memory or cancels) nothing is written.
Finding: ontology-only storage is available for a database with no
  ontology.
Disposition: retain.
```

```text
Test: O03
Mode: embedded with `--preview ontology`, HTTP and Bolt
Status: PASS
Evidence: `apply` returned constraintsCreated 9, constraintsDropped 1,
  skipped none. The graph type then declares Component and Location element
  types, keys, property types, the required `name`, and the LOCATED_AT
  endpoint and property types. Creating a Component without `name` is
  refused; a node with an undeclared label is accepted (the type is open).
  The extensions survive. The independently created uniqueness constraint
  was dropped (it was part of the current graph type, which `apply`
  replaces, as documented); the independently created index stayed.
Finding: applying replaces the whole current graph type, including
  constraints the user created separately. V5 must show this before
  applying.
Disposition: retain, with that V5 constraint.
```

```text
Test: O04
Mode: embedded with `--preview ontology`, HTTP and Bolt
Status: PASS
Evidence: an incompatible document (a required property the data lacks) is
  stored by `set`; `apply` then fails with ConstraintValidationFailed naming
  an offending element. The previous graph type stays in force and data is
  unchanged, but the stored document is now the rejected proposal. A
  structurally invalid document is refused by `set` with a path
  (`/nodes/broken/label`). No dry-run or validate procedure exists: the
  ontology procedures are apply, drop, get and set.
Finding: after a failed apply, stored intent and enforcement differ. V5 must
  show that state and offer to restore the previous document.
Disposition: retain, with that V5 constraint.
```

```text
Test: O05
Mode: embedded with `--preview ontology`, HTTP and Bolt
Status: PASS
Evidence: `ALTER CURRENT GRAPH TYPE` SET, ADD, ALTER and DROP of a node
  element type all work, as do ADD and DROP of a relationship element type
  whose endpoints name existing node element types
  (`(:Component =>)-[:LOCATED_AT => {mode :: STRING}]->(:Location =>)`). A
  standalone node element type without properties, `(:Location =>)` as in
  the PHASE0.md example, is refused ("single-label node type with empty
  property set"); the Relate documentation neither allows nor forbids it.
  An ALTER adding a required property that existing nodes lack is refused.
  Direct changes leave the stored ontology unchanged. Following this up with
  the CLI: an ontology whose relationship ends at a node with no properties
  passes `set` but fails `apply` with a syntax error in the generated graph
  type (see [relate-bugs.md](relate-bugs.md)).
Finding: direct graph type editing is available and independent of the
  stored ontology.
Disposition: retain; upstream issue for the `apply` failure.
```

```text
Test: O06
Mode: embedded with `--preview ontology`, HTTP and Bolt
Status: PASS
Evidence: a named RANGE index and a named uniqueness constraint were
  created, listed with the expected names, targets and properties, and
  dropped. Exposed types seen: RANGE and LOOKUP indexes; uniqueness, key,
  existence, property type and relationship endpoint label constraints.
Disposition: retain.
```

```text
Test: O07
Mode: embedded with `--preview ontology`, HTTP and Bolt
Status: PASS
Evidence: `db.ontology.drop()` removes the document; the applied graph type,
  its constraints and the data remain, and `name` is still required.
  Replacing the document without applying leaves enforcement unchanged.
Disposition: retain.
```

## Upstream issues

Neither blocks V2. Both are reproduced with the Relate CLI alone and written
up as issues in [relate-bugs.md](relate-bugs.md).

1. CORS preflight and HTTP rollback (T04): `Access-Control-Allow-Methods`
   lists `GET, POST, OPTIONS`, so a browser on another origin cannot send the
   documented `DELETE` rollback. The server accepts the `DELETE` itself.
2. Ontology apply with a property-less endpoint node (O05): a document that
   `set` accepts fails `apply` with a syntax error in the generated graph
   type, where the documentation promises a named failure or a skip.

Documented behaviour that the application must follow (no upstream action):
typed temporal HTTP parameters fold to strings; byte arrays cannot be
stored; ontology documents are stored in canonical form; `apply` replaces
the whole graph type; the HTTP error code 42000 covers most engine errors.

## Proposed changes to the plan

### N09: session token in the printed URL

Decided with the developer, December 2026, for review by the maintainers.

PHASE0.md N09 says not to expose tokens in printed public URLs. Instead, the
printed UI URL and the URL given to `$BROWSER` are the same and carry a
session token in the fragment, for example `http://127.0.0.1:8080/#token=…`.

- Reason: a token in printed output leaks only if the user shares that output
  (CI logs, shared terminals, screen sharing, pasted transcripts). That is the
  user's responsibility, as with other CLI tools that print credentials, and
  not a problem this project can solve. Common local tools such as Jupyter
  make the same trade-off.
- The alternative considered, sending a single-use token only to `$BROWSER`
  and printing a plain URL plus a separate login code, is not meaningfully
  safer: the `$BROWSER` command line is briefly visible to other users of the
  host through the process list either way, and it adds a second login path
  for manual opening.
- A fragment is never sent to the server, so the token stays out of request
  logs and `Referer` headers. The token stays valid for the life of the
  process, so the printed URL can be reopened.

Browser-side handling, confirmed with the developer, December 2026, and
shown to work in N09 and L03:

- The page reads the token from the fragment, stores it in `localStorage`,
  and removes it from the address bar. `localStorage` is scoped to the full
  origin including the port, survives reloads and is shared by tabs on that
  origin. A token from an earlier process is rejected and the page asks the
  user to open the newly printed URL.
- Cookies are not used: a cookie for a host is sent to every port on that
  host, so separate instances would collide and the session would be sent to
  unrelated local services.
- Native endpoints require the token in a request header, which a
  cross-origin page cannot send without a preflight that the front server
  refuses.
- Browsers cannot set headers on a WebSocket handshake, so Bolt does not use
  the session token. For local stores the native host generates a random
  database password per run and returns it only from the token-protected
  session endpoint. The page uses it for Bolt authentication and for HTTP
  Basic auth.

### N09: Host allowlist against DNS rebinding

Found during N09. Decided with the developer, December 2026, for review by
the maintainers.

A page served from an attacker's name that resolves to 127.0.0.1 is
same-origin with itself, so the `Origin` check passes, and the WebSocket
upgrade carries no session token. Without further checks such a page could
open the Bolt WebSocket and reach the database login (for a remote target,
the remote server's login). The front server now serves only requests whose
`Host` is a loopback name (`localhost`, `*.localhost`, a loopback address) or
the `--host` address; with an unspecified `--host` (0.0.0.0 or ::) it
accepts any `Host`, since the user has already chosen to listen beyond
loopback. Upstream Relate takes the same approach (loopback-only origins by
default).

Consequence: forwarding that presents another host name to the server, such
as a browser-based port forwarding service with its own domain, is refused.
VS Code Remote SSH and Dev Containers forward to `localhost` and are
unaffected. If such services must work, V2 needs an option to accept a named
host.

### S01: read-only sidecar files

PHASE0.md asks that a failed save keeps the original file. An atomic replace
by rename would silently replace a file the user made read-only, so the
prototype refuses to save over a read-only file. Decided with the developer,
December 2026, as V2 behaviour, for review by the maintainers.

## Conclusions

The proxy findings below describe the disposable prototype. For the V2 behaviour of database URLs on the command line, see the [product specification](../../docs/PROJECT.md#4-command-line-interface).

**Tested versions and platforms.** Relate v1.5.0 (engine and server crates
at `2e1b4ad8`), neo4j-driver 5.28.3, Chromium 159, on Linux aarch64 in a VS
Code dev container. No other platform was tested.

**Hosting and single port.** One Rust executable opens the store once,
starts the upstream HTTP Query API and Bolt servers on private loopback
listeners, and puts a small hyper front server on the one public port. The
front server serves the embedded page and the `/relateviz/` endpoints,
forwards `/db/` to the HTTP listener and relays WebSocket upgrades to the
Bolt listener. The same front server proxies one remote HTTP or Bolt
target. The page builds every URL from its own origin, so forwarded and
remapped ports work. Native code is about 900 lines of Rust in the
prototype. No upstream changes were needed.

**Transports.** HTTP and Bolt both work directly from a static page, through
the embedded single port, and through the remote proxy, with identical
results under one shared representation. Transport-specific code is about
130 lines for HTTP and 120 for Bolt. Bolt has one advantage: explicit
transactions work from a cross-origin page. HTTP has the simpler server
side. Keeping both costs little.

**Identity and values.** Element IDs are the identity on both transports.
They are stable across reopen in testing but should not be relied on across
sessions. Integer is BigInt and Number is Float throughout; temporal,
duration, point and byte values have one typed form; writes go through one
helper that builds temporal values in Cypher, which avoids the documented
HTTP folding. Byte arrays and map properties cannot be stored; virtual
entities are marked by the query that produced them.

**Persistence.** Adjacent and explicit sidecar files, browser import and
export, and ontology extensions (including a metadata-only ontology) all
work. Ontology storage is canonicalised and must be read back before
editing.

**Confirmed constraints for V3–V5.**

- V3: edit by element ID with parameters and dynamic identifiers.
  Relationship type or endpoint changes are a transactional
  replace-and-delete with a new ID. Byte-array properties do not exist;
  maps cannot be stored. In direct cross-origin HTTP mode, avoid explicit
  transactions or use Bolt, unless upstream adds DELETE to the preflight.
- V4: presentation saves never call `apply`. Edit the stored canonical
  document. Sidecars and memory are always available; the ontology needs the
  preview enabled on the server.
- V5: `apply` replaces the whole graph type, including separately created
  constraints, and has no dry run. A failed apply leaves the stored
  document different from enforcement. Graph type DDL is independent of the
  stored ontology. Until the upstream issue is fixed, an ontology with a
  relationship to a property-less node cannot be applied.

**Outstanding.** A VS Code remapped local port, Remote SSH and an explicit
SSH tunnel (L02), other operating systems (N01, L01), TLS remote targets
(N06, N07), and the release-build licence notice file.

**Recommendation: proceed with V2**, on the architecture above, keeping both
transports. The limitations above restrict particular modes or later
features, not the architecture. The two upstream issues do not block
starting.

## Other findings

- HTTP explicit transactions: begin returns 201 with the transaction id in
  the body (`transaction.id`, e.g. `tx-0`); no `Location` header was seen.
- Licences: every crate in the dependency graph uses a permissive licence
  compatible with Apache-2.0 (`cargo metadata`). The bundled `neo4j-driver`
  and d3 browser builds are Apache-2.0 and ISC respectively; the minified
  files carry no licence header. A distributed binary needs a third-party
  licence file covering the embedded JavaScript and the Rust crates;
  upstream Relate generates one (`about.toml`, `THIRDPARTY-NOTICES.md`).
