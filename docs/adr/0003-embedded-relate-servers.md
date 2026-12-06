---
type: adr
area: native
date: 2026-12-05
name: 0003-embedded-relate-servers
status: proposed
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
[RESULTS.md](../../phase0/RESULTS.md)). The Relate engine is published on
crates.io, but the server crates are not: upstream marks them
`publish = false`, so their public functions carry no semantic-versioning
promise. Upstream does document embedding as an intended use: the HTTP and
Bolt crates export their listener entry points so that another process can
serve an embedded database, and `relate serve` itself uses those entry
points. The upstream serve loops never return and offer no shutdown handle.

In this record, "embed" means running the upstream servers inside the
RelateViz process. Cargo fetches and builds the upstream source at the
pinned commit; none of it is copied into this repository.

## Decision

Depend on the Relate engine, HTTP, Bolt, authentication and serve crates as
Git dependencies, all pinned to the same release commit. Take the engine
from Git as well, so the dependency graph contains exactly one `relate`
crate. Use no patches, forks or vendored copies.

Open the store once and share that one database instance between every
enabled listener, using the same public entry points that `relate serve`
uses. Each upstream server runs on its own thread.

Shut down by exiting the process. Process exit releases the store lock; the
executable does not try to stop the upstream servers individually.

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

## Consequences

Builds need network access to the upstream Git repository on first fetch.
RelateViz can only move between upstream releases whose server crates still
expose the entry points it uses; these are public but not a published,
versioned API, so an upgrade may need small wiring changes.

Because shutdown is process exit, the executable cannot close one database
and open another in the same run. Switching databases means starting a new
process.

If upstream publishes the server crates, moving to registry dependencies
would be a new decision.

## Verification

Phase 0 N01 and N03 passed on Linux aarch64. In V2:

1. `cargo tree` shows one `relate` crate, and every Relate crate at the same
   revision.
2. A value written through one listener is read through the other.
3. While RelateViz holds a store, the reference CLI is refused with a lock
   error. After SIGINT, SIGTERM and a lifecycle exit, the reference CLI
   reopens the store with the expected contents.
