---
type: adr
area: native
date: 2026-12-05
name: 0002-single-port-front-server
status: proposed
tags:
  - hosting
  - networking
title: Serve the UI and database through one port with a front server
---

# ADR-0002 — Serve the UI and database through one port with a front server

## Context

`docs/PROJECT.md` makes single-port operation a significant requirement:
the browser may run on another machine, behind a forwarded port whose number
differs from the one RelateViz bound. It leaves the mechanism to Phase 0,
naming two candidates: extending the upstream HTTP server, or a small reverse
proxy in front of upstream listeners.

Phase 0 found that the upstream HTTP extension API cannot serve the frontend,
because its reply body is always a JSON object. It also found that the
browser Bolt driver always opens its WebSocket at the root path of the host
and port and has no option for another path (T02, N04 in
[RESULTS.md](../../phase0/RESULTS.md)).

The Phase 0 prototype forwarded database traffic to upstream listeners on
private loopback ports. Upstream also exports entry points that serve one
HTTP connection or one Bolt WebSocket session on a stream the caller
supplies. Handing traffic to those in-process worked for both transports,
with every upstream control except the connection caps still applied and no
measurable cost
([issue #10](https://github.com/zafnz/relateviz/issues/10),
[evidence](../../phase0/investigations/10-in-process-serving/README.md)).

## Decision

The native executable runs a small front server on the one public port. For
a local database it hands database traffic to upstream in-process, with no
private listener ([ADR-0003](0003-embedded-relate-servers.md)). The front
server:

- serves the web application's assets, which are compiled into the
  executable, and owns `GET /`;
- serves the native endpoints under `/relateviz/` (session, heartbeat,
  visualisation configuration);
- hands each `/db/` request to upstream's HTTP connection entry point
  (`relate_http::serve_connection`) over an in-memory stream;
- hands any WebSocket upgrade to upstream's Bolt WebSocket session entry
  point (`relate_bolt::websocket::serve_websocket`) in the same way.

After its own checks ([ADR-0007](0007-session-authentication.md),
[ADR-0008](0008-host-allowlist.md)) the front server removes `Origin` before
handing a request over, because upstream treats a request without `Origin`
as a non-browser client.

The front server closes every HTTP connection after one response, as Relate
does, so that a browser never resends a statement that timed out
([ADR-0009](0009-dual-transport.md)). It disables Nagle's algorithm
(`TCP_NODELAY`) on every connection it accepts.

The web application derives native and embedded database endpoints from
`window.location`. For a direct database connection it uses the URL in the
connection screen. The upstream discovery document stays private.
The page checks the session endpoint to detect a native host. A plain
static server offers direct connections only.

The optional `--http` and `--bolt` listeners are additional upstream
listeners on the same database instance and access mode. The UI does not use
them.

## Alternatives

- **Extend the upstream HTTP server.** Not possible without modifying
  Relate: extension replies are JSON only, so it cannot serve assets or
  relay a WebSocket.
- **Expose the upstream listeners directly on separate public ports.** This
  needs two or three forwarded ports and breaks when a forwarded port is
  remapped, which is the case single-port operation exists for.
- **Route Bolt on a WebSocket path such as `/bolt`.** The browser driver
  cannot connect to a path, so the front server treats every WebSocket
  upgrade as Bolt.
- **Launch `relate serve` and proxy to it.** Excluded by `docs/PROJECT.md`:
  the executable must not need a Relate executable at runtime.
- **Forward to private loopback listeners,** as the Phase 0 prototype did.
  It works, but holds two extra ports for each run that other local
  processes can reach, and needs a byte relay for the WebSocket. In-process
  hand-off was as fast: the median `RETURN 1` took 0.8 ms through private
  listeners and 0.7 ms in-process over HTTP, and 0.5 ms and 0.4 ms over Bolt
  ([issue #10](https://github.com/zafnz/relateviz/issues/10)). It stays the
  fallback for Bolt if upstream withdraws the WebSocket entry point: a
  private Bolt listener, with HTTP still handed over in-process.

## Consequences

One forwarded port carries everything, and remapped ports need nothing
extra. No change to Relate is needed. The front server is project code that
sits on the request path of every database call, so it must stay small: it
hands traffic over, and does not interpret Cypher, the Query API or Bolt.

Every WebSocket on the public port is Bolt. A later feature that wants its
own WebSocket needs a different mechanism or a revision of this decision.

A local run listens only on the public port and on any optional listeners
the user asks for. The front server's checks still leave the database
reachable to local clients: the Bolt WebSocket cannot carry the session
header, and a client that sends no `Origin` passes the origin check. So the
database connections are authenticated as well
([ADR-0007](0007-session-authentication.md)).

Upstream's HTTP connection entry point is documented for embedding (Relate
[ADR-0428](https://github.com/relatedb/relate/blob/main/docs/adr/0428-embeddable-http-query-api.md)).
The Bolt WebSocket entry point is public and described in Relate
[ADR-0266](https://github.com/relatedb/relate/blob/main/docs/adr/0266-bolt-websocket-transport.md),
but Relate's Bolt specification still names the listener as the embedding
path. RelateViz relies on it as it is (agreed with the maintainers, December
2026); the fallback is in Alternatives.

Closing each connection after one response means a new TCP connection for
every request on the public port. Without `TCP_NODELAY`, each Bolt query
through the Phase 0 front server took about 44 ms, and a 200,000-row Bolt
result 12.7 s instead of 3.9 s
([issue #10](https://github.com/zafnz/relateviz/issues/10)).

## Verification

Phase 0 N04, N05 and N08 passed. In V2:

1. With a local database, confirm from the browser's network log that every
   request, including the Bolt WebSocket, uses the page's origin.
2. Repeat through a forward that changes the port, and run a query and an
   explicit transaction over each transport.
3. Check a VS Code remapped local port, Remote SSH and an explicit `ssh -L`
   tunnel, which Phase 0 L02 left outstanding.
4. Run the executable from an empty directory with no Node.js or Relate
   executable on `PATH` and confirm the application loads.
5. With a local database and no optional listeners, the process listens on
   one port only.
6. A statement that exceeds its budget through the front server is sent to
   the database once, not resent by the browser.
7. A Bolt `RETURN 1` through the front server takes about as long as one
   sent directly to an optional `--bolt` listener.

[Issue #10](https://github.com/zafnz/relateviz/issues/10) ran the in-process
hand-off against Relate `main` at `6822725` (version 1.5.1, before its
release); the harness and evidence are in
[`phase0/investigations/10-in-process-serving/`](../../phase0/investigations/10-in-process-serving/).
