# Issue #13: limits and exit behaviour of the embedded servers

Experiment for [issue #13](https://github.com/zafnz/relateviz/issues/13).
It measures the upstream defaults that the embedded servers inherit
(statement timeout, connection caps, idle limits) and the cost of exiting
with and without a final checkpoint, for
[ADR-0003](../../docs/adr/0003-embedded-relate-servers.md) and
[ADR-0006](../../docs/adr/0006-process-lifecycle.md).

Tested against Relate `main` at `682272563ce1a125d546cf79f102530ffff7ea70`
(workspace version 1.5.1, not yet tagged), with neo4j-driver 5.28.3 in Node.

## What it does

`src/main.rs` builds one binary, `server-limits`:

- `gen STORE NODES` builds a disposable fixture through the engine: Person
  (70 %, a fifth also Employee), Product (24 %), Company (5 %) and City (1 %)
  nodes with some absent and mixed-type properties, and 3.88 relationships
  per node of five types.
- `serve` is a cut-down front server (from the issue #10 experiment) over one
  database. `--mode tcp` reaches the upstream servers through private loopback
  listeners, as [ADR-0002](../../docs/adr/0002-single-port-front-server.md)
  describes; `--mode inproc` hands connections to upstream in-process, as in
  issue #10, behind a cap the host applies itself. `--http`/`--bolt` add the
  optional listeners. `--caps shared` gives every listener one connection cap,
  as the Phase 0 prototype does (`investigations/phase0/src/embed.rs`); `--caps separate`
  gives the UI's path one cap and the optional listeners another.
  `--checkpoint-on-exit` calls `Database::checkpoint_if_pending` on SIGINT or
  SIGTERM, as `relate serve` does; without it the process exits as the
  prototype does. `--write-load N` runs N small commits before serving.
- `reopen STORE` times a writable reopen and a first query.

`scripts/run-checks.js` has four sections and writes
[evidence/results.json](evidence/results.json):

- `queries`: representative V2 discovery and layout queries (Phase 0 D01–D13
  and the explorer's first steps) through the front server over HTTP and over
  Bolt, timed against the default budget.
- `timeouts`: a statement past a per-request budget and past the server
  default, on each transport, through private listeners and in-process.
- `caps`: 128 idle connections held on the optional `--http`, then on
  `--bolt`, while the UI path runs a query over HTTP and opens a Bolt
  WebSocket session.
- `exit`: 10,000 commits, then SIGTERM with and without a final checkpoint,
  then a reopen; for a directory store and a `.rl` bundle.

[evidence/manual-checks.txt](evidence/manual-checks.txt) records the checks
run by hand: a 100,000-commit session, durability modes from the
environment, the expression memory limit and per-label counts.

## Running

```sh
npm ci
cargo build --release
BIN=$CARGO_TARGET_DIR/release/server-limits
$BIN gen /scratch/big1m 1000000 && $BIN gen /scratch/big1m.rl 1000000
BIN=$BIN STORE=/scratch/big1m STORE_RL=/scratch/big1m.rl WORK=/scratch/work \
  FIXTURE="1M nodes" timeout 1800 node scripts/run-checks.js [queries|timeouts|caps|exit]
```

Fixture stores are never written: each section copies them into `WORK`.
Set `QUERIES_KEY` to keep a `queries` run against another fixture apart.

## Results

### Statement timeout

Every discovery and layout query finished well inside the 30 s default:

| Query | 1M nodes, 3.88M rels | 3M nodes, 11.64M rels |
| --- | --- | --- |
| `db.labels()`, `db.relationshipTypes()`, indexes, constraints | ≤ 28 ms | ≤ 28 ms |
| Node, relationship and label-set counts (D12) | ≤ 1 ms | ≤ 1 ms |
| `db.propertyKeys()` | 0.7 s | 3.9–4.2 s |
| `db.schema.nodeTypeProperties()` / `relTypeProperties()` | 0.5–0.7 s | 2.2–3.5 s |
| `db.schema.visualization(false)` | 1.7 s | 8.3 s |
| Endpoint label and type counts (D13) | 5.1–5.2 s | 19.1–19.4 s |
| Labels counted with `UNWIND labels(n)` | 0.8 s | fails: expression memory limit |
| One-node and two-hop expansion, 1,000–2,000-row layout samples | ≤ 0.12 s | ≤ 0.12 s |
| `MATCH (n) RETURN n LIMIT 25000` | 0.34 s HTTP, 0.14 s Bolt | 0.33 s HTTP, 0.11 s Bolt |

HTTP and Bolt take the same time except for large results, where HTTP's JSON
is slower. Endpoint counting grows faster than the relationship count and
would pass 30 s at roughly 4.5M nodes and 17M relationships of this shape. A
per-label count (`MATCH (n:Person) RETURN count(n)`) answers in under a
millisecond, so the sidebar does not need the `UNWIND` form.

A statement past its budget, the same through private listeners and
in-process:

| | HTTP | Bolt |
| --- | --- | --- |
| Request budget (`maxExecutionTime: 0.5` / `tx_timeout: 500`) | 408, `42000`, `query timed out after 500ms` | `Neo.ClientError.Transaction.TransactionTimedOutClientConfiguration` |
| Server default (30 s) | 408, `42000`, `query timed out after 30s` | `Neo.ClientError.Transaction.TransactionTimedOut` |

The Bolt session stays usable after a timeout.

### Connection caps

128 idle connections held by an external client on an optional listener:

| | Prototype: one shared cap | Separate caps (private listeners) | In-process, host cap |
| --- | --- | --- | --- |
| On `--http` | UI HTTP 502 proxy error, UI WebSocket refused | UI unaffected | UI unaffected |
| On `--http`, after 11 s | upstream's 10 s header deadline closed them; UI recovered | UI unaffected | UI unaffected |
| On `--bolt` | UI HTTP 502, UI WebSocket refused | UI unaffected | UI unaffected |
| On `--bolt`, after 11 s | still held (Bolt idles out at 300 s); UI still refused | UI unaffected | UI unaffected |
| 129th connection to `--bolt` | closed | closed | closed |

An over-cap connection is accepted and closed with no response. The front
server sees the upstream connection close before a reply
(`upstream request failed: connection error`) and answers 502.

### Exit

10,000 small commits on the 1M fixture (`results.json`, `exit`):

| | Directory store | `.rl` bundle |
| --- | --- | --- |
| Reopen of the untouched fixture | 3.9 s | 3.8 s |
| Log after the session | 2.3 MB | inside the bundle |
| Exit without checkpoint, then reopen | exit 57 ms; reopen 3.9 s, all commits present | exit 57 ms; reopen 3.9 s, all commits present |
| `checkpoint_if_pending` on exit, then reopen | exit 2.2 s; reopen 4.0 s | exit 2.2 s; reopen 4.0 s |
| Exit after a timed checkpoint (interval 5 s), then reopen | reopen 4.0 s | reopen 4.0 s |
| Read-only, `checkpoint_if_pending` on exit | 0 ms, nothing written | 0 ms, nothing written |

After 100,000 commits the log held 2.4 MB and the reopen took 4.1 s: upstream's
log-rotation and timed (300 s) checkpoints keep the log short during a
session. The final checkpoint costs about 2 s per million nodes after writes
and does not make the next open faster.

### Settings the embedding API exposes

Each upstream listener takes its own configuration, so every setting below
can differ between the UI's path and the optional listeners. In-process
hand-off (issue #10) passes the same structures to `serve_connection` and
`serve_websocket`.

| Setting | HTTP (`HttpConfig`) | Bolt (`ConnConfig`, `WsConfig`) |
| --- | --- | --- |
| Statement budget and ceiling | `statement_timeout` | `limits.timeout` |
| Connection cap | `connection_cap` (shareable `ConnectionCap`) or `max_connections` | the `ConnectionCap` passed to `serve_listener_with_cap`; `WsConfig` WebSocket session cap |
| Idle and handshake limits | `read_timeout`, `write_timeout`, `header_deadline`, `body_deadline` | `limits.handshake_timeout`, `limits.idle_timeout`, `limits.pull_idle_timeout`, `limits.keep_alive_interval` |
| Explicit transactions | `transactions` (`TxRegistry::with_limits`: idle expiry, open cap) | live with the connection |
| Result and body size | `max_body_bytes` | `limits.max_result_bytes` |
| Origins | `allowed_origins` | `WsConfig` origin policy |

Engine settings are per database, not per listener: `OpenOptions` fields
such as `checkpoint_interval`, `durability_mode` and
`expression_memory_limit`. A field left unset reads upstream's `RELATE_*`
environment variable, as `relate serve` does.
