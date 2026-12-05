# Phase 0 results

In progress. Test IDs and pass criteria are defined in [PHASE0.md](PHASE0.md).

## Tested versions and platform

| Item | Version |
| --- | --- |
| Relate engine and server crates | Git `2e1b4ad81adb06a7d248f861cfc788a4fb9dfc68` (tag v1.5.0) |
| Reference Relate CLI | v1.5.0 `relate-linux-arm64`, release signature and SHA256 verified |
| Rust toolchain | see `rust-toolchain.toml` |
| Node.js (development only) | v26.14.0 |
| Bolt client used for native checks | `neo4j-driver` 5.28.3 (Node build) |
| Platform | Linux aarch64, development container |

## Results

```text
Test: N01 (partial: native build only; asset bundling not yet run)
Mode: embedded
Status: NOT RUN (build half passes)
Evidence: phase0/Cargo.toml depends on relate, relate-http, relate-bolt,
  relate-auth and relate-serve as Git dependencies pinned to one revision.
  The engine is on crates.io but the server crates are `publish = false`, so
  all five come from Git to keep a single `relate` crate in the graph. No
  features, patches or link configuration were needed. The debug binary links
  only libc, libm and libgcc_s. Run from an unrelated directory with PATH
  reduced to /usr/bin:/bin and no `relate` executable available.
Finding: the embedding half of N01 is viable with no upstream changes.
Disposition: retain; bundle assets next.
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

## Early findings for later tests

- N04: `relate_http::HttpExtension` lets a host add routes on the Query API
  listener, but its `Reply` body is always a JSON object, so it cannot serve
  HTML, JavaScript or other static assets. `GET /` is the upstream discovery
  document. Single-port hosting therefore needs a small front server that
  serves assets and forwards database routes to a private loopback listener,
  or that hands database connections to `relate_http::serve_connection`.
- N04: the discovery document advertises absolute URLs built from the
  listener address (`http://127.0.0.1:7474/...`, `bolt://127.0.0.1:7687`).
  The UI must derive endpoints from its own origin, not from this document,
  when proxied.
- T01: the reference server returns typed JSON with integers as strings
  (`{"$type":"Integer","_value":"2"}`) and element IDs of the form
  `4:rl-id:n1` / `5:rl-id:r4`.
