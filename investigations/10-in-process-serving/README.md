# Issue #10: serve database connections in-process

Experiment for [issue #10](https://github.com/zafnz/relateviz/issues/10).
It checks whether the front server
([ADR-0002](../../docs/adr/0002-single-port-front-server.md)) can hand
`/db/` requests and Bolt WebSocket upgrades straight to the upstream Relate
code, with no private loopback listener, and what that costs.

Tested against Relate `main` at `682272563ce1a125d546cf79f102530ffff7ea70`
(workspace version 1.5.1, not yet tagged). See
[evidence/environment.txt](evidence/environment.txt).

## What it does

`src/main.rs` is a cut-down copy of the Phase 0 front server (loopback `Host`
check, same-`Origin` check, session token on `/db/`) with two modes:

- `--mode tcp`: the prototype's design. Private loopback listeners run
  `relate_http::serve` and `relate_bolt::serve_listener_with_cap`, and the
  front server connects to them over TCP.
- `--mode inproc`: no private listener. After its checks the front server
  writes the request into an in-memory pipe (`tokio::io::duplex`). The far
  end is served on a new thread by `relate_http::serve_connection` (one HTTP
  request) or `relate_bolt::websocket::serve_websocket` (one Bolt WebSocket
  session). A small adapter (`BlockingPipe`) gives those blocking functions a
  `Read + Write` stream that honours the read and write timeouts upstream
  arms through `SocketTimeouts`.

Both modes send the parsed request onwards with the same hyper client code,
so only the byte stream differs. Optional `--http` and `--bolt` listeners
share the same database instance. Every run uses a `:memory:` store.

`scripts/run-checks.js` drives both modes from headless Chromium (the
browser Bolt driver over WebSocket, `fetch` for HTTP) and from Node, and
writes [evidence/results.json](evidence/results.json).

## Running

```sh
npm ci
cargo build --release
BIN=$CARGO_TARGET_DIR/release/inproc-serving \
  NODE_PATH=/path/to/playwright/node_modules timeout 900 node scripts/run-checks.js
```

Playwright with Chromium is a throwaway install, as in
[phase0/README.md](../phase0/README.md#integration-checks).

## Results

All figures come from `evidence/results.json` (release build, one run).

| Check | `tcp` (prototype) | `inproc` |
| --- | --- | --- |
| HTTP query, explicit transaction (begin, run, commit) | pass | pass |
| Bolt query and explicit transaction over the WebSocket | pass | pass |
| Writes on one transport read on the other | pass | pass |
| 200,000-row HTTP result | 295 ms | 297 ms |
| 200,000-row Bolt result | 3.9 s | 3.9 s |
| `RETURN 1` over HTTP, median / p95 of 300 | 0.8 / 0.9 ms | 0.7 / 0.8 ms |
| `RETURN 1` over Bolt, median / p95 of 300 | 0.5 / 0.6 ms | 0.4 / 0.6 ms |
| 50 parallel HTTP requests, 20 parallel Bolt sessions | all succeed | all succeed |
| No token / foreign `Origin` / foreign `Host` on the WebSocket | 401 / 403 / 403 | 401 / 403 / 403 |
| Wrong database password, HTTP and Bolt | refused | refused |

Per-listener controls on the in-process path:

| Control | Applies in-process? | Evidence |
| --- | --- | --- |
| Statement timeout (`HttpConfig::statement_timeout`, `ConnLimits::timeout`) | Yes | 300 ms limit: HTTP 408 `42000`, Bolt `TransactionTimedOut` |
| HTTP explicit transactions (`TxRegistry`) | Yes, if one `HttpConfig` is shared by every request | begin, run and commit on separate requests |
| HTTP origin allowlist, header and body deadlines | Yes, inside `serve_connection`; deadlines hold during a read only if the host's stream has a read timeout | code reading (Relate ADR-0451 §3) |
| HTTP connection cap (`connection_cap`, `max_connections`) | **No**: only the accept loop applies it | cap 1, 20 parallel requests: `tcp` 1 × 200 and 19 × 502; `inproc` 20 × 200 |
| Bolt WebSocket session cap and origin policy (`WsConfig`) | Yes, inside `serve_websocket` | cap 1: the second session fails with `ServiceUnavailable` |
| Bolt handshake and idle timeouts (`ConnLimits`) | Yes, through `SocketTimeouts` on the host's stream | idle limit 2 s: `bolt: idle timeout; closing connection` after 2.0 s |
| Bolt accept-time cap (`ConnLimits::max_connections`) | **No**: only the accept loop applies it | code reading |

With upstream authentication off (`AuthConfig::None`), a client without an
`Origin` header gets `101 Switching Protocols` on the public port, and the
browser driver runs a query with arbitrary credentials. `/db/` still needs
the session token.

## Findings

1. **It works.** The front server keeps its checks and then hands the
   already-parsed request to `serve_connection` or `serve_websocket` through
   an in-memory pipe. No private listener is needed, and no bytes have to be
   replayed by hand: the hyper client writes the parsed request into the
   pipe, as it writes it to the private socket today.
2. **The cost is small.** The pipe adapter is about 55 lines and the two
   hand-off functions about 35 more; they replace the code that starts the
   private listeners. Latency and throughput are
   the same as with the private listeners. The host must also:
   - give each HTTP hand-off a read and write timeout (here 10 s and 30 s)
     and an 8 MiB thread stack (`relate_serve::DEFAULT_CONNECTION_STACK_BYTES`),
     as upstream's accept loop does;
   - run each Bolt session on a thread with the query worker's stack
     (`relate::QUERY_WORKER_STACK_BYTES`), and set `local_address` and
     `caller_thread_carries_worker_stack` in `ConnConfig`;
   - cap concurrent hand-offs itself, for example with a
     `relate_serve::ConnectionCap` permit per hand-off, because the accept
     loop's caps do not run;
   - share one `HttpConfig` (and so one transaction registry) between all
     HTTP hand-offs.
3. **Upstream authentication is still needed for Bolt.** Without the private
   ports, `/db/` is protected by the session token alone. The Bolt WebSocket
   on the public port cannot carry the token, and the front server lets
   through a client that sends no `Origin`, so any local process can open a
   Bolt session there. Bolt therefore still needs a database credential:
   the generated password of ADR-0007 or a token-checking authenticator
   (issue #11). The optional `--http` and `--bolt` listeners need it in any
   case.
4. **Optional listeners share the instance.** A write through the
   in-process Bolt path is read through the `--http` and `--bolt`
   listeners, and the reverse.
5. **API stability.** All the server crates are `publish = false`
   (Relate ADR-0560), as are the listener functions the prototype uses
   today. `serve_connection` is a documented embedding entry point
   (Relate ADR-0428, accepted; `docs/api/http/spec.md`).
   `serve_websocket`, `SocketTimeouts` and the `ConnConfig` fields are
   public. The Bolt specification still names `serve_listener` as the
   embedding path, so the Bolt side depends on more public-but-undocumented
   surface than the listener path does.
6. **Unrelated to this question:** Bolt over the front server costs about
   44 ms per query unless the accepted socket sets `TCP_NODELAY` (median
   43.7 ms in `tcp` mode, 44.2 ms in `inproc` mode with Nagle's algorithm
   left on; `basics_*_nagle` in the results). The Phase 0 front server does
   not set it.
