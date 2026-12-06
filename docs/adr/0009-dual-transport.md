---
type: adr
area: web
date: 2026-12-05
name: 0009-dual-transport
status: proposed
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

Phase 0 compared the results of sixteen statements over HTTP and Bolt,
both directly and through the embedded single port. All matched
(T03 in [RESULTS.md](../../investigations/phase0/RESULTS.md)). The prototype used about 130 lines
of transport-specific code for HTTP and 120 for Bolt. The experiments
shared the code above those adapters.

[Issue #14](https://github.com/zafnz/relateviz/issues/14) checked how each
transport reports failures, conflicts, timeouts and expiry on the target
Relate release, directly and through the embedded host
([evidence](../../investigations/14-transport-behaviour/README.md)).
Relate speaks Bolt 4.4 and 5.4, and element IDs exist only from Bolt 5.0: at
4.4 the driver substitutes the numeric ID, so a node and a relationship can
share an ID and lookups by element ID find nothing. The Relate engine never
retries a write-write conflict; the first transaction to commit wins. Bolt
reports a conflict with a retryable code, so the driver's managed
transaction functions retry it without telling the caller.

## Decision

Support both transports in every operating mode that can offer them.

Each transport has one small adapter that connects, runs a statement with
parameters, runs an explicit transaction (begin, run, commit, roll back),
and converts values to and from the shared representation of
[ADR-0010](0010-graph-value-representation.md) and
[ADR-0011](0011-graph-identity.md). HTTP uses `fetch` against the typed
Query API format. Bolt uses the existing browser build of the Neo4j
JavaScript driver over WebSocket.

The Bolt adapter requires Bolt 5. After connecting it reads the negotiated
version from the driver's server information and refuses a connection below
5 with a message naming the version, because the identity model of
[ADR-0011](0011-graph-identity.md) needs element IDs.

Neither adapter retries a statement or a transaction. The Bolt adapter uses
auto-commit statements and explicit transactions only, never the driver's
managed transaction functions (`executeRead`, `executeWrite`), whose retry
cannot be turned off.

Everything above the adapters, including graph extraction, discovery,
editing and ontology operations, is written once against the shared
representation. A difference between transports is fixed in the adapter or
in shared code, never by branching on the transport in a feature.

Every failure is classified once, in shared code, as a transport error, an
authentication error or a database error, and keeps the server's message.
The two transports report different error codes, and HTTP reports most
engine errors under one generic code, so a specific condition such as a
constraint violation is recognised from the message text when a feature
needs to. The shared code also recognises these database errors on both
transports:

| Condition | HTTP | Bolt |
| --- | --- | --- |
| Statement timeout | status 408 | `Neo.ClientError.Transaction.TransactionTimedOut` or `…TimedOutClientConfiguration` |
| Write-write conflict, including two transactions writing the same unique value | 400 `42000` with message `write-write conflict` | `Neo.TransientError.Transaction.Outdated` |
| Transaction ended: expired, or already closed | 404 `42N90` or 404 `42000` on a transaction route | not applicable: a Bolt transaction ends only with its connection |

A conflict is reported when the losing transaction commits, or by the
auto-commit statement itself. It is shown to the user as a conflict and is
never retried automatically. After a failed statement in an explicit
transaction the only accepted action is a rollback: HTTP answers later
statements and commit with 400 `42000`, and the Bolt driver refuses them
itself.

Protocol details may be shown in connection status and diagnostics.

## Alternatives

- **HTTP only.** The server side is simpler and needs no driver. It would
  lose direct connections to Bolt-only servers.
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
against those versions. The pinned driver offers 5.x first, and every Relate
release has spoken 5.4, so the Bolt 5 requirement refuses only a server or
relay limited to 4.4. The driver has no setting to refuse 4.4 during the
handshake, so the check runs after connecting.

An HTTP explicit transaction is rolled back after 60 seconds idle by
default; its next request answers 404 `42N90` and later ones 404 `42000`. A
Bolt transaction lives as long as its connection. The application treats an
ended transaction as rolled back and says so; keeping an HTTP transaction
alive while a user edits is a question for transactional editing in V3.

Browsers resend a request that receives HTTP 408 on a reused keep-alive
connection: in testing, Chromium sent one timed-out statement three times.
Relate closes every HTTP connection after one response, so direct
connections are unaffected. The embedded front server must do the same
([ADR-0002](0002-single-port-front-server.md)), or a statement timeout runs
the statement again.

A static page connecting directly needs the server to allow its origin
unless the page is on a loopback origin: `--origin` for HTTP and
`--ws-allow-origin` for Bolt, both naming the page's origin. Without them the
browser blocks the HTTP request, which the server answers with 403, and the
server refuses the WebSocket upgrade with 403. A page served from a public
address over plain HTTP cannot reach a database on a loopback or private
address at all in Chromium, whatever the server allows. A page served over
HTTPS needs the database behind TLS, which `relate serve` does not provide
itself.

Recognising conditions from message text is fragile across Relate versions.
Such matching is kept in one place and covered by the comparison check.

At the tested Relate revision, a page on a different origin from the server
cannot roll back an explicit HTTP transaction, because the server's CORS
preflight does not allow `DELETE`. This affects only direct HTTP
connections, from loopback and allowlisted origins alike. Embedded database
requests are same-origin. An upstream report is drafted in
[relate-bugs.md](../../investigations/phase0/relate-bugs.md). The fix is expected before
RelateViz implements transactional editing, so no workaround is built.

## Verification

Phase 0 T01–T04 passed, apart from the rollback limitation above. Issue #14
repeated the failure checks on Relate `main` at `6822725` (version 1.5.1),
directly and through the embedded host with private listeners and
in-process, with the results above. In V2:

1. Keep a comparison check that runs result, value, parameter and discovery
   statements through both adapters in direct and embedded modes and
   compares the shared representation.
2. Check commit, rollback, bad credentials, an unreachable server, invalid
   Cypher, a constraint violation, an empty result, a statement timeout, a
   write-write conflict at commit, two transactions writing the same unique
   value, a failed statement inside a transaction and an expired HTTP
   transaction on both transports, and confirm each is classified the same
   way and nothing is retried.
3. Connect the Bolt adapter through a relay that offers only Bolt 4.4 and
   confirm it refuses the connection with a message naming the version.
4. Send a statement that times out through the embedded front server from
   the browser and confirm the server receives it once.
5. When the Relate revision is raised, re-run the direct cross-origin HTTP
   rollback and record whether the upstream fix has landed.
