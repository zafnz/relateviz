---
type: adr
area: native
date: 2026-12-05
name: 0005-remote-proxy-scope
status: accepted
tags:
  - proxy
  - security
title: Proxy one remote target, fixed on the command line
---

# ADR-0005 — Proxy one remote target, fixed on the command line

## Context

Given a remote URL, RelateViz proxies the database through its UI listener
so that the database needs to be reachable only from the machine running
RelateViz. `docs/PROJECT.md` requires that this does not become an
unrestricted network proxy. Phase 0 showed both an HTTP and a Bolt target
can be proxied by the front server of
[ADR-0002](0002-single-port-front-server.md) without any protocol
translation (N06, N07 in [RESULTS.md](../../phase0/RESULTS.md)).

## Decision

The proxy target is the single URL given on the command line. Nothing in a
browser request can select or change it.

The URL scheme selects the one transport offered for that run:

- for an HTTP target, the front server forwards only `/db/` requests to it,
  and refuses WebSocket upgrades;
- for a Bolt target, the front server relays WebSocket upgrades to the
  remote Bolt port as bytes, and does not serve `/db/`. The remote server
  must accept Bolt over WebSocket on that port, as `relate serve` does.

Forwarded HTTP requests need the session token
([ADR-0007](0007-session-authentication.md)), and every request passes the
origin and host checks ([ADR-0008](0008-host-allowlist.md)). The front
server strips its own session header and `Origin` before forwarding.

The user enters the remote database's credentials in the page. They pass
through the proxy to the remote server. The native host does not accept
them on the command line and does not store them.

When the proxy itself cannot reach the target, it marks its response so the
application reports a transport error naming the target, not a database
error.

Without a target on the command line the proxy is off: the application
offers direct connections from the browser only.

## Alternatives

- **Let the connection screen choose a proxy target.** `docs/PROJECT.md`
  calls proxied connections from the connection screen desirable. A target
  chosen by a browser request is exactly the open-proxy shape the
  specification forbids, and needs its own protection design. It is left for
  a later decision.
- **Offer both transports for one remote target.** The native host would
  have to discover or be told the second endpoint. One URL, one transport
  is predictable and was enough for every Phase 0 check.
- **Terminate Bolt in the native host and re-speak it upstream.** That is a
  protocol implementation, which the project rules exclude.

## Consequences

The proxy cannot be steered to another host, and it forwards nothing except
database traffic. A user who wants the other transport for a remote server
restarts RelateViz with the other URL.

Database credentials for a remote target are held by the browser
application for the session, as they are for a direct connection.

TLS targets (`https://`, `bolt+s://`) were not tested in Phase 0. Supporting
them is expected but must be verified, including the choice of a TLS library
that builds without system packages.

## Verification

Phase 0 N06 and N07 passed against a plaintext reference server. In V2:

1. Through each proxy, run discovery, a transaction with commit and
   rollback, and the error cases, and confirm every browser request uses the
   RelateViz origin.
2. Confirm a request without the session token is refused, that paths
   outside `/db/` are not forwarded, and that the unused transport is
   refused.
3. Stop the remote server and confirm the application reports a transport
   error that names the target.
4. Repeat the first step against `https://` and `bolt+s://` targets.
