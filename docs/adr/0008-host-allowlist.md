---
type: adr
area: security
date: 2026-12-05
name: 0008-host-allowlist
status: proposed
tags:
  - security
  - networking
title: Allowlist the Host header to block DNS rebinding
---

# ADR-0008 — Allowlist the Host header to block DNS rebinding

## Context

A page served from an attacker's host name that resolves to `127.0.0.1` is
same-origin with itself, so a check that `Origin` matches the request's own
host passes. The Bolt WebSocket upgrade carries no session token
([ADR-0007](0007-session-authentication.md)). Phase 0 found that, with only
the origin check, such a page could open the Bolt WebSocket and reach the
embedded database login (N09 in
[RESULTS.md](../../investigations/phase0/RESULTS.md)).

Upstream Relate does not check `Host`. It blocks DNS rebinding with an
`Origin` allowlist on state-changing HTTP requests and on WebSocket
upgrades, and lets requests without an `Origin` through (Relate
[ADR-0455](https://github.com/relatedb/relate/blob/main/docs/adr/0455-state-changing-method-origin-guard.md),
[ADR-0459](https://github.com/relatedb/relate/blob/main/docs/adr/0459-authenticated-websocket-origin-default.md)).
A `Host` check reaches the same goal and is stricter, because it also
covers requests that carry no `Origin`, such as a same-origin `GET` from a
rebinding page.

## Decision

The front server serves a request only if its `Host` header names:

- `localhost` or a name under `.localhost`;
- a loopback address; or
- the address given with `--host`.

Any other `Host` is refused, for ordinary requests and for WebSocket
upgrades, before any other handling. This is in addition to the origin
check, not a replacement for it.

When `--host` is an unspecified address (`0.0.0.0` or `::`), any `Host` is
accepted: the user has chosen to listen beyond loopback, and the names by
which the machine may be reached are not known.

## Alternatives

- **Origin check alone.** Does not stop rebinding, as described above.
- **Rely on database authentication for Bolt.** The session token is
  strong, but leaving the login reachable from any web page is an
  unnecessary exposure.
- **Always require an explicit list of allowed names.** Safer when
  listening beyond loopback, but it makes `--host 0.0.0.0` unusable without
  further flags.

## Consequences

Forwarding that presents its own host name to the server is refused. This
includes browser-based port forwarding services that serve each port on a
domain of their own. VS Code Dev Containers and Remote SSH forward to
`localhost` and are unaffected.

If such services need to work, an option to accept a named host can be
added. That is a small extension of this decision and has not been
designed.

With an unspecified `--host`, rebinding protection is off, and the session
token and database authentication are the remaining protections. The
documentation for `--host` must say so.

The additional `--http` and `--bolt` listeners are upstream listeners, not
behind the front server, so this decision does not cover them. They follow
upstream's default policy with authentication on: no `Host` check; a
state-changing HTTP request or a WebSocket upgrade that carries an `Origin`
is served only for a loopback origin or the hosted Neo4j Browser and
Console (`https://browser.neo4j.io`, `https://console.neo4j.io`); a request
without an `Origin` is served. The hosted Neo4j applications can therefore
connect to these listeners with the printed database credentials.
RelateViz sets no WebSocket session cap on them, so only their shared
connection cap bounds them
([ADR-0003](0003-embedded-relate-servers.md);
[issue #11](https://github.com/zafnz/relateviz/issues/11),
[evidence](../../investigations/11-session-auth/README.md)).

## Verification

Phase 0 N09 passed. In V2:

1. A request and a WebSocket upgrade with `Host` and `Origin` both set to a
   foreign name on the right port answer 403.
2. `localhost`, a `.localhost` name and `127.0.0.1` on the bound port are
   served, over IPv4 and, where bound, IPv6 loopback.
3. With `--host` set to a specific non-loopback address, that address is
   served and a foreign name is refused.
4. With `--host 0.0.0.0`, a foreign `Host` is served.
5. On an additional `--http` or `--bolt` listener, a request or WebSocket
   upgrade with a foreign `Origin` answers 403, and one from
   `https://browser.neo4j.io` is accepted.
