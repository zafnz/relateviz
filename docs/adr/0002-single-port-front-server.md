---
type: adr
area: native
date: 2026-12-05
name: 0002-single-port-front-server
status: accepted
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

## Decision

The native executable runs a small front server on the one public port. For
a local database it also starts the upstream HTTP Query API and Bolt servers
on private loopback listeners with dynamically allocated ports
([ADR-0003](0003-embedded-relate-servers.md)). The front server:

- serves the web application's assets, which are compiled into the
  executable, and owns `GET /`;
- serves the native endpoints under `/relateviz/` (session, heartbeat,
  visualisation configuration);
- forwards `/db/` to the private HTTP listener;
- relays any WebSocket upgrade to the private Bolt listener, copying bytes
  once both sides have switched protocols.

After its own checks ([ADR-0007](0007-session-authentication.md),
[ADR-0008](0008-host-allowlist.md)) the front server removes `Origin` before
forwarding, because upstream treats a request without `Origin` as a
non-browser client.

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

## Consequences

One forwarded port carries everything, and remapped ports need nothing
extra. No change to Relate is needed. The front server is project code that
sits on the request path of every database call, so it must stay small: it
forwards and relays, and does not interpret Cypher, the Query API or Bolt.

Every WebSocket on the public port is Bolt. A later feature that wants its
own WebSocket needs a different mechanism or a revision of this decision.

Each local run holds two extra loopback ports. They are reachable by other
local processes, which is why local stores always require database
authentication ([ADR-0007](0007-session-authentication.md)).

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
