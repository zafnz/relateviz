---
type: adr
area: native
date: 2026-12-05
name: 0003-embedded-relate-servers
status: accepted
tags:
  - relate
  - dependencies
title: Embed the upstream Relate servers from Git-pinned crates
---

# ADR-0003 — Embed the upstream Relate servers from Git-pinned crates

## Context

`docs/PROJECT.md` requires local hosting to reuse the upstream Relate server
implementations against a single embedded database instance, without
forking Relate, implementing a wire protocol or launching `relate serve`.
[ADR-0001](0001-development-environment.md) already requires the engine and
server crates to share one upstream revision.

Phase 0 established how this works in practice (N01, N03 in
[RESULTS.md](../../investigations/phase0/RESULTS.md)). The Relate engine is published on
crates.io, but the server crates are not: upstream marks them
`publish = false`, so their public functions carry no semantic-versioning
promise. Upstream does document embedding as an intended use: the HTTP and
Bolt crates export their listener entry points so that another process can
serve an embedded database, and `relate serve` itself uses those entry
points. The upstream serve loops never return and offer no shutdown handle.
Upstream also exports entry points that serve one HTTP connection or one
Bolt WebSocket session on a stream the caller supplies; they apply the same
controls as the listeners, except the connection caps, which only the
listeners' accept loops apply
([issue #10](https://github.com/zafnz/relateviz/issues/10)).

In this record, "embed" means running the upstream servers inside the
RelateViz process. Cargo fetches and builds the upstream source at the
pinned commit; none of it is copied into this repository.

## Decision

Depend on the Relate engine, HTTP, Bolt, authentication and serve crates as
Git dependencies, all pinned to the same release commit. Take the engine
from Git as well, so the dependency graph contains exactly one `relate`
crate. Use no patches, forks or vendored copies.

Open the store once and share that one database instance between the UI's
database connections and every enabled optional listener. The UI's
connections are handed to upstream's per-connection entry points by the
front server ([ADR-0002](0002-single-port-front-server.md)); every hand-off
shares one HTTP configuration, so an HTTP explicit transaction can span
requests. The optional `--http` and `--bolt` listeners use the same listener
entry points as `relate serve`, each on its own thread.

For each hand-off, RelateViz supplies what upstream's accept loops otherwise
provide: a blocking stream that honours the read and write timeouts upstream
sets on it, the HTTP read and write timeouts themselves, and the thread
stack sizes upstream's accept loops use.

Keep upstream's served limits on every listener, except the connection
caps:

- **Statement timeout:** upstream's default budget of 30 seconds with no
  ceiling. A request may set its own budget (HTTP `maxExecutionTime`, Bolt
  `tx_timeout`).
- **Connection caps:** the UI's database connections and the optional
  `--http` and `--bolt` listeners have separate caps of 128 each, upstream's
  default, so external clients cannot use up the UI's connections. The
  optional listeners share one cap. Upstream applies caps only in its
  accept loops, so RelateViz applies the UI cap to its hand-offs itself,
  with upstream's `ConnectionCap` type.
- **Idle and transaction limits:** upstream's defaults. A Bolt connection
  closes after 300 seconds idle; an HTTP explicit transaction expires after
  60 seconds idle, with at most 128 open. A Bolt WebSocket session counts
  against its listener's connection cap and has no cap of its own.

Shut down by exiting the process, without a final checkpoint. Process exit
releases the store lock; the executable does not try to stop the upstream
servers individually. Every commit is written to the write-ahead log, so
process exit loses nothing, and upstream's log-rotation and timed
checkpoints keep the log short, so the next open replays it quickly.

An upgrade moves all five crates to one new release commit in a single
change. The same change updates the reference CLI release used for
comparison checks, so the embedded engine and the reference server always
match.

## Alternatives

- **Take the engine from crates.io and the servers from Git.** Cargo would
  build two `relate` crates, and the servers would not accept a database
  opened by the other one.
- **Track an upstream branch.** Builds would stop being reproducible, and a
  storage or protocol change could arrive without a reviewed upgrade.
- **Ask upstream for a shutdown handle before proceeding.** Not needed:
  Phase 0 showed the store reopens immediately after the process exits on a
  signal or on its own.
- **One connection cap shared by every listener,** as the Phase 0
  prototype had. With 128 idle connections held on `--http` or `--bolt`,
  every UI request failed with a proxy error until the external client let
  go: 10 seconds for idle HTTP connections, 300 seconds for Bolt
  ([issue #13](https://github.com/zafnz/relateviz/issues/13)).
- **A final checkpoint on planned exit,** as `relate serve` takes with
  `checkpoint_if_pending`. On a store of 1,000,000 nodes it delayed exit by
  about 2 seconds after writes and made the next open no faster: reopening
  took 3.9 to 4.1 seconds either way, and after 100,000 commits the log held
  2.4 MB ([issue #13](https://github.com/zafnz/relateviz/issues/13)).
- **A longer embedded statement timeout.** Representative V2 discovery and
  layout queries took at most 5 seconds on a store of 1,000,000 nodes and
  3,880,000 relationships, and at most 19 seconds at three times that size
  ([issue #13](https://github.com/zafnz/relateviz/issues/13)). Work that needs longer can set its own budget.

## Consequences

Builds need network access to the upstream Git repository on first fetch.
RelateViz can only move between upstream releases whose server crates still
expose the entry points it uses; these are public but not a published,
versioned API, so an upgrade may need small wiring changes.

Because shutdown is process exit, the executable cannot close one database
and open another in the same run. Switching databases means starting a new
process.

A statement that runs past its budget fails and the session stays usable:
HTTP answers 408 with code `42000`; Bolt answers
`Neo.ClientError.Transaction.TransactionTimedOut`, or
`…TransactionTimedOutClientConfiguration` when the request set the budget.
The explorer's discovery queries have to fit the default budget on large
stores; counting relationship endpoint combinations is the slowest of them.

A connection over an optional listener's cap is accepted and closed with no
response. A UI request over the UI cap is refused by the front server with
an error response.

Engine settings belong to the database, not to a listener: the checkpoint
interval, durability mode and memory limits. Those RelateViz does not set
follow upstream's `RELATE_*` environment variables, as they do for
`relate serve`. The expression memory limit (256 MiB by default) refuses
some aggregations over a large store, such as counting labels with
`UNWIND labels(n)` on 3,000,000 nodes.

If upstream publishes the server crates, moving to registry dependencies
would be a new decision.

## Verification

Phase 0 N01 and N03 passed on Linux aarch64. In V2:

1. `cargo tree` shows one `relate` crate, and every Relate crate at the same
   revision.
2. A value written over the UI's HTTP connection is read over its Bolt
   connection and through `--http` and `--bolt`, and a value written
   through `--bolt` is read over the UI's HTTP connection.
3. While RelateViz holds a store, the reference CLI is refused with a lock
   error. After SIGINT, SIGTERM and a lifecycle exit, the reference CLI
   reopens the store with the expected contents.
4. With 128 idle connections held on `--http`, and then on `--bolt`, the UI
   still runs queries over HTTP and Bolt; a 129th `--bolt` connection is
   closed.
5. A statement past a request budget, and one past the 30-second default,
   fails with the timeout error on each transport, and the next statement on
   the same session succeeds.
6. After writes, SIGTERM and a reopen, every committed change is present.
7. With 128 UI database connections held open, a 129th is refused with an
   error response, and the optional listeners still accept connections.

[Issue #13](https://github.com/zafnz/relateviz/issues/13) ran items 4 to 6 against Relate `main` at `6822725`
(version 1.5.1, before its release); the harness and evidence are in
[`investigations/13-server-limits/`](../../investigations/13-server-limits/).
