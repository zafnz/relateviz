---
type: adr
area: security
date: 2026-12-05
name: 0008-host-allowlist
status: accepted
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
database login, or the remote server's login in proxy mode (N09 in
[RESULTS.md](../../phase0/RESULTS.md)).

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
- **Rely on database authentication for Bolt.** The generated password is
  strong, but leaving the login reachable from any web page is an
  unnecessary exposure, and in proxy mode the login belongs to someone
  else's server.
- **Always require an explicit list of allowed names.** Safer when
  listening beyond loopback, but it makes `--host 0.0.0.0` unusable without
  further flags.

Upstream Relate takes the same approach, accepting loopback origins by
default.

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

## Verification

Phase 0 N09 passed. In V2:

1. A request and a WebSocket upgrade with `Host` and `Origin` both set to a
   foreign name on the right port answer 403.
2. `localhost`, a `.localhost` name and `127.0.0.1` on the bound port are
   served, over IPv4 and, where bound, IPv6 loopback.
3. With `--host` set to a specific non-loopback address, that address is
   served and a foreign name is refused.
4. With `--host 0.0.0.0`, a foreign `Host` is served.
