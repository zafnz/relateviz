---
type: adr
area: web
date: 2026-12-05
name: 0009-dual-transport
status: accepted
tags:
  - transport
  - http
  - bolt
title: Support HTTP and Bolt behind one shared result representation
---

# ADR-0009 — Support HTTP and Bolt behind one shared result representation

## Context

`docs/PROJECT.md` asks for both the HTTP Query API and Bolt when the cost is
reasonable, and allows one to be dropped if supporting both would spread
duplicated or protocol-specific code through the application. It made the
choice a Phase 0 outcome.

Phase 0 ran the same sixteen statements through both transports, directly,
through the embedded single port and through the remote proxies, and
compared the results (T01–T04 in [RESULTS.md](../../phase0/RESULTS.md)). All
matched. The transport-specific code in the prototype was about 130 lines
for HTTP and 120 for Bolt; every experiment above that was shared.

## Decision

Support both transports in every operating mode that can offer them.

Each transport has one small adapter that connects, runs a statement with
parameters, runs an explicit transaction (begin, run, commit, roll back),
and converts values to and from the shared representation of
[ADR-0010](0010-graph-value-representation.md) and
[ADR-0011](0011-graph-identity.md). HTTP uses `fetch` against the typed
Query API format. Bolt uses the existing browser build of the Neo4j
JavaScript driver over WebSocket.

Everything above the adapters, including graph extraction, discovery,
editing and ontology operations, is written once against the shared
representation. A difference between transports is fixed in the adapter or
in shared code, never by branching on the transport in a feature.

Every failure is classified once, in shared code, as a transport error, an
authentication error or a database error, and keeps the server's message.
The two transports report different error codes, and HTTP reports most
engine errors under one generic code, so a specific condition such as a
constraint violation is recognised from the message text when a feature
needs to.

Protocol details may be shown in connection status and diagnostics.

## Alternatives

- **HTTP only.** The server side is simpler and needs no driver. It would
  lose Bolt-only remote servers and the Bolt proxy mode.
- **Bolt only.** It would add a driver dependency to every deployment and
  lose servers that expose only the Query API.
- **A general transport or database abstraction.** Excluded by the project
  rules; two adapters with the same handful of functions are enough.

## Consequences

The application works with whichever interface a server exposes, at the
cost of keeping two adapters equivalent. A comparison check that runs the
same statements through both and compares the shared representation guards
that equivalence, and is extended whenever an adapter changes.

The browser Bolt driver is a bundled dependency of the web application.
Relate speaks Bolt 4.4 and 5.4 only, so driver upgrades must be checked
against those versions.

Recognising conditions from message text is fragile across Relate versions.
Such matching is kept in one place and covered by the comparison check.

At the tested Relate release, a page on a different origin from the server
cannot roll back an explicit HTTP transaction, because the server's CORS
preflight does not allow `DELETE`. This affects only direct HTTP
connections; proxied and embedded modes are same-origin. It is reported
upstream ([relate-bugs.md](../../phase0/relate-bugs.md)) and expected to be
fixed before RelateViz implements transactional editing, so no workaround
is built.

## Verification

Phase 0 T01–T04 passed, apart from the rollback limitation above. In V2:

1. Keep a comparison check that runs result, value, parameter and discovery
   statements through both adapters in direct and embedded modes and
   compares the shared representation.
2. Check commit, rollback, bad credentials, an unreachable server, invalid
   Cypher, a constraint violation and an empty result on both transports,
   and confirm each is classified the same way.
3. When the Relate revision is raised, re-run the direct cross-origin HTTP
   rollback and record whether the upstream fix has landed.
