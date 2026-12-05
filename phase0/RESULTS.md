# Phase 0 results

In progress. Test IDs and pass criteria are defined in [PHASE0.md](PHASE0.md).

## Tested versions and platform

| Item | Version |
| --- | --- |
| Relate engine and server crates | Git `2e1b4ad81adb06a7d248f861cfc788a4fb9dfc68` (tag v1.5.0) |
| Reference Relate CLI | v1.5.0 `relate-linux-arm64`, release signature and SHA256 verified |
| Rust toolchain | see `rust-toolchain.toml` |
| Node.js (development only) | v26.14.0 |
| Bolt driver | `neo4j-driver` 5.28.3 (browser build in `web/`; Node build for native checks) |
| Browser | Chromium headless shell 159.0.8154.6, driven by Playwright 1.65.2 (throwaway install, not a project dependency) |
| Platform | Linux aarch64, development container |

## Results

```text
Test: N01
Mode: embedded
Status: PASS (development platform only)
Evidence: phase0/Cargo.toml depends on relate, relate-http, relate-bolt,
  relate-auth and relate-serve as Git dependencies pinned to one revision.
  The engine is on crates.io but the server crates are `publish = false`, so
  all five come from Git to keep a single `relate` crate in the graph. No
  features, patches or link configuration were needed. index.html, test.js
  and the driver's browser build are compiled in with `include_bytes!`. The
  binary was copied to an empty directory with only a fixture store and run
  under `env -i PATH=/nonexistent` (no Node, no `relate`, no frontend files);
  the page loaded and the HTTP and Bolt browser checks passed. Runtime
  libraries: libc, libm, libgcc_s and the dynamic loader. Debug binary
  543 MB; release build 41.7 MB, 30.4 MB stripped.
Finding: no upstream changes needed. Portability beyond glibc Linux aarch64
  is untested.
Disposition: retain.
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
  OpenMode}`, `relate_http::{serve, HttpConfig}`, `relate_auth::AuthConfig`,
  `relate_serve::ConnectionCap`, `relate_bolt::{serve_listener_with_cap,
  transport::Transport::loopback_embedded, websocket::WsConfig::resolve,
  protocol::ConnConfig}`. Both serve loops diverge and have no shutdown
  handle; shutdown is process exit, which releases the store lock. A clean
  shutdown path (signal handling, dropping the `Database`) still needs to be
  shown for L03.
Disposition: retain.
```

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
  answers 403. Response sample (scalar, credentials removed):
  {"data":{"fields":["value"],"values":[[{"$type":"String","_value":"phase0"}]]},
   "bookmarks":[],...}. Graph values arrive as
  {"$type":"Node","_value":{"_element_id":"4:rl-id:n1","_labels":[...],
  "_properties":{...}}} and relationships carry `_start_node_element_id`
  and `_end_node_element_id`. Writes return a `counters` object.
Finding: direct browser HTTP works out of the box from loopback origins.
  Other origins need the server's `--origin` setting.
Disposition: retain.
```

```text
Test: T02
Mode: direct Bolt, same static page, reference server on bolt://127.0.0.1:7687
Status: PASS
Evidence: the driver's browser build ran the same three checks over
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
Status: PASS for result values, identity and parameters. Transactions and
  errors are compared under T04; the D, M and O suites run through both
  transports as they are implemented.
Evidence: the "Compare HTTP and Bolt" check runs ten statements through both
  adapters and compares the shared representation (rows as a multiset): the
  G01 queries, the G02 identity query, the G03 typed-value query plus a zoned
  datetime, local types and a sub-second duration, and a parameter
  round trip (BigInt above 2^53, Float, list and map). All ten match in both
  modes. The first run found two differences, both fixed in the shared code
  rather than per transport: the driver writes Time as
  `03:04:05.123000000+01:00` where HTTP writes `03:04:05.123+01:00`, and the
  HTTP encoder had sent the JavaScript number 1 as Integer while the driver
  sends every Number as Float.
Finding: one shared representation covers both transports.
  - Values: Integer is BigInt everywhere and Number means Float, for results
    and for parameters, so 9007199254740993 survives and Integer/Float stay
    distinct. Temporal values are kept as typed text with trailing zeros of
    fractional seconds removed. Durations are compared as months, days,
    seconds and nanoseconds; points as SRID and coordinates.
  - Identity: both transports return the same element ID strings
    (`4:rl-id:n0`, `5:rl-id:r0`). `id()` returned 0 for both a node and a
    relationship, so numeric IDs share values across entity kinds; use the
    element ID and keep node and relationship lookups separate.
  - Paths: HTTP sends an alternating node/relationship list, the driver sends
    start plus segments; both normalise to nodes and relationships with
    start/end IDs, which keep direction.
  - Errors (documented upstream, not a discrepancy): HTTP `errors[].code`
    holds a GQLSTATUS-style code (42N06 syntax, but 42000 for any other
    engine error, including a constraint violation); Bolt reports
    `Neo.ClientError...` codes, and the driver fills `gqlStatus` with 50N42
    because Relate speaks Bolt 4.4 and 5.4 only. Over HTTP, a constraint
    violation can only be recognised from the message text.
  - Field names for an empty Bolt result come from `result.keys()`.
  Transport-specific code in web/test.js: HTTP about 100 lines (adapter,
  typed parameter encoder, value decoder with duration and point parsers),
  Bolt about 60 lines (adapter, value decoder).
Disposition: retain both transports.
```

```text
Test: N04
Mode: embedded, `relateviz fixture.rl --ui 8080`
Status: PASS
Evidence: the HTTP extension API cannot serve the frontend (see below), so a
  small hyper/tokio front server owns the public port. It serves the bundled
  assets and `/relateviz/session`, forwards `/db/...` to a private loopback
  HTTP Query API listener, and forwards any WebSocket upgrade to a private
  loopback Bolt listener, copying bytes after both sides switch protocols.
  Browser network log: every request (assets, session, POST
  /db/neo4j/query/v2, WS /) used http://127.0.0.1:8080. Repeated through a
  plain TCP forward on 18080 opened as http://localhost:18080/: all requests
  used that origin and both transports passed unchanged. An explicit HTTP
  transaction (begin with a write, read inside it, DELETE rollback, read
  after) worked through the forwarded origin. Cross-origin POST and WebSocket
  upgrade through the front server answer 403.
Finding: one public port carries UI, HTTP and Bolt. The page derives every
  endpoint from `window.location`, never from the upstream discovery
  document, so remapped ports need nothing extra. The front server checks
  that `Origin`, when present, equals `Host`, then removes `Origin` before
  forwarding: upstream treats requests without `Origin` as non-browser
  clients. `Host` is passed through. The UI owns `GET /`, so the upstream
  discovery document is not exposed on the public port. This also covers
  the optional embedded Bolt-over-WebSocket routing experiment.
Disposition: retain; session protection still to add under N09.
```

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

Browser-side handling, confirmed with the developer, December 2026, still to be
proven in N09:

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

## Early findings for later tests

- N04: `relate_http::HttpExtension` lets a host add routes on the Query API
  listener, but its `Reply` body is always a JSON object, so it cannot serve
  HTML, JavaScript or other static assets. `GET /` is the upstream discovery
  document, whose URLs are built from the request's `Host` header.
- T04: upstream CORS preflight answers allow only `GET, POST, OPTIONS`, while
  rollback of an explicit HTTP transaction is `DELETE /db/{db}/query/v2/tx/{id}`.
  A cross-origin page (direct mode) may be unable to roll back; to check in
  T04. Same-origin through the front server is unaffected.
- HTTP explicit transactions: begin returns 201 with the transaction id in the
  body (`transaction.id`, e.g. `tx-0`); no `Location` header was seen.
- Licences: every crate in the dependency graph uses a permissive licence
  compatible with Apache-2.0 (`cargo metadata`). The bundled `neo4j-driver`
  browser build is Apache-2.0 with a LICENSE file and no NOTICE, and the
  minified file has no licence header. A distributed binary needs a
  third-party licence file covering the embedded driver and the Rust crates;
  upstream Relate generates one (`about.toml`, `THIRDPARTY-NOTICES.md`).
