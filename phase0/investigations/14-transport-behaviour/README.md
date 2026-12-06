# Issue #14: transport behaviour on the target Relate release

Experiment for [issue #14](https://github.com/zafnz/relateviz/issues/14),
for [ADR-0009](../../../docs/adr/0009-dual-transport.md) and
[ADR-0011](../../../docs/adr/0011-graph-identity.md).

Tested against Relate `main` at `682272563ce1a125d546cf79f102530ffff7ea70`
(workspace version 1.5.1, not yet tagged), with neo4j-driver 5.28.3 in Node
and, as the browser build, in headless Chromium.
[evidence/results.json](evidence/results.json) holds every result.

## What it does

`src/main.rs` builds `transport-behaviour`, an embedded host: a cut-down
front server (from the issue #10 and #13 experiments) over one `:memory:`
database. `--mode tcp` reaches the upstream servers through private
loopback listeners, as ADR-0002 describes; `--mode inproc` hands
connections to upstream in-process, as in issue #10. It serves the test
page from `--static DIR`, requires the session header on `/db/`, and relays
a WebSocket upgrade on any path to Bolt. It prints one `TRACE` line per
request to stderr. Two environment variables change its connection
handling: `NO_KEEP_ALIVE=1` closes every browser connection after one
response, as `relate serve` does; `KEEP_ALIVE_AFTER_UPSTREAM_CLOSE=1` drops
the upstream's `Connection: close`, as the issue #10 and #13 harnesses did.

`scripts/page-checks.js` runs in the page. `scripts/run-checks.js` starts
the servers, drives Chromium and writes the evidence. Sections:

- `browser`: the same checks on HTTP and Bolt against three targets: a
  static page on a loopback origin connecting directly to `relate serve`,
  and the page served by the embedded host in each mode. Checks: negotiated
  Bolt version and element IDs; a statement past a per-request budget and
  past the server default (set to 2 s); a write-write conflict between two
  explicit transactions; two transactions creating the same unique value
  ([Relate ADR-0439](https://github.com/relatedb/relate/blob/main/docs/adr/0439-commit-time-uniqueness.md));
  a uniqueness violation in auto-commit; a failed statement inside a
  transaction, then another statement, commit and rollback; a managed
  transaction (`executeWrite`) that loses a conflict, with the default retry
  time and with `maxTransactionRetryTime: 0`; invalid Cypher; bad
  credentials; an empty result.
- `retry408`: one statement that times out, sent from the page through the
  embedded host in three connection-handling configurations, counting the
  requests the host receives.
- `origin`: a page on a loopback origin and on `http://static.test:8000`
  (resolved to loopback by Chromium), against `relate serve` with default
  settings and with `--origin` and `--ws-allow-origin` naming the page. A
  fourth case serves the same page from Playwright's request routing, so
  Chromium places it in the public address space. Also the raw preflight
  answers for `DELETE`.
- `bolt44`: Node driver over TCP, directly and through a relay that rewrites
  the client's version proposals to Bolt 4.4 only. Checks the negotiated
  version, an adapter-side check that refuses anything below Bolt 5, element
  IDs at each version and lookups by them.
- `idle`: an HTTP explicit transaction (direct and embedded) and a Bolt
  transaction left idle for 65 s, then used.

## Running

```sh
npm ci
cargo build --release
npm install --prefix /some/dir playwright && npx --prefix /some/dir playwright install chromium
RELATE=/path/to/relate BIN=$CARGO_TARGET_DIR/release/transport-behaviour \
  NODE_PATH=/some/dir/node_modules timeout 900 node scripts/run-checks.js [section ...]
```

`RELATE` is the Relate CLI built from the same revision. The run takes
about two minutes, most of it the `idle` wait.

## Results

The direct, embedded (private listeners) and embedded (in-process) targets
gave the same results unless stated.

| Condition | HTTP | Bolt |
| --- | --- | --- |
| Negotiated version | n/a | 5.4; 4.4 only through the limiting relay |
| Statement past a per-request budget | 408 `42000`, `query timed out after 1s` | `Neo.ClientError.Transaction.TransactionTimedOutClientConfiguration` |
| Statement past the server default | 408 `42000` | `Neo.ClientError.Transaction.TransactionTimedOut` |
| Write-write conflict, explicit transactions | both statements succeed; the second commit fails 400 `42000`, `write-write conflict`; the first commit's value stays | the same, at commit: `Neo.TransientError.Transaction.Outdated`, retryable |
| Two transactions create the same unique value | the second commit fails as a write-write conflict (400 `42000`) | the second commit fails `Outdated`, `write-write conflict` |
| Uniqueness violation, auto-commit | 400 `42000`, `ConstraintValidationFailed: ... uniqueness` | `Neo.ClientError.Schema.ConstraintValidationFailed` |
| Failed statement in a transaction | 400 with the statement's code (`22G03` for `/ by zero`); the transaction stays listed | the statement's code (`Neo.ClientError.Statement.ArithmeticError`) |
| Next statement, then commit | 400 `42000`, `transaction failed; rollback required`; the failed commit closes the transaction (a later rollback is 404) | refused by the driver itself before sending; rollback succeeds |
| Writes of the failed transaction | discarded | discarded |
| Managed transaction losing a conflict | n/a | retried silently: 2 attempts, the second commits; the same with `maxTransactionRetryTime: 0` |
| Invalid Cypher | 400 `42N06` | `Neo.ClientError.Statement.SyntaxError` |
| Bad credentials | 401 `42NFF`, after the one-second failed-login delay | `Neo.ClientError.Security.Unauthorized` |
| HTTP transaction idle 65 s | next statement 404 `42N90` `expired after 60s idle`; commit and rollback then 404 `42000` not found; its write discarded | Bolt transaction still usable; commit succeeded |

Bolt 4.4 (`bolt44`): the driver reports the numeric id as the element ID
(`"0"`), so the first node and the first relationship of a fresh database
both have element ID `"0"`, and `elementId(n) = $id` with the driver's value
finds nothing. The server's own `elementId()` still returns `4:rl-id:n0`.
At 5.4 the driver's and the server's element IDs are the same and lookups
succeed. The pinned driver offers 5.8 to 5.0 first and has no setting to
refuse 4.4; `driver.getServerInfo()` reports the negotiated version, and
the check in `requireBolt5` refuses 4.4 with a clear message. Every Relate
release since v0.1.0 speaks 5.4.

Managed transactions: the driver measures the retry time from the first
failure, so a retry time of 0 still allows one retry. Only explicit
transactions and auto-commit statements are never retried.

`retry408`: Chromium resends a request that receives 408 on a reused
keep-alive connection. With keep-alive on, one timed-out statement reached
the host three times (and the next one twice), and the page waited 3 s for a
1 s budget. Passing the upstream's `Connection: close` on still allowed one
resend, because the request went out on a connection kept alive by an
earlier response. With every connection closed after one response, as
`relate serve` does, each statement ran once. Direct connections to
`relate serve` were never resent.

`origin`:

- Loopback page, default server: HTTP and Bolt work; rollback by `DELETE`
  fails in the browser, because the preflight answers
  `Access-Control-Allow-Methods: GET, POST, OPTIONS`. The page committed the
  transaction instead.
- `http://static.test:8000`, default server: HTTP preflight has no
  `Access-Control-Allow-Origin` (a direct `POST` is 403 `origin is not
  allowed`); the WebSocket upgrade is refused with 403.
- The same page with `--origin` and `--ws-allow-origin` naming it: HTTP and
  Bolt work; rollback by `DELETE` still fails.
- The same page placed in the public address space: Chromium blocks both
  transports before they reach the server (`the request client is not a
  secure context and the resource is in more-private address space
  loopback`; `ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS`).
- The `DELETE` preflight answers the same three methods for an allowlisted
  non-loopback origin.
