---
type: adr
area: security
date: 2026-12-05
name: 0007-session-authentication
status: proposed
tags:
  - security
  - session
title: Authenticate the browser with a fragment token and generated database credentials
---

# ADR-0007 — Authenticate the browser with a fragment token and generated database credentials

## Context

Loopback binding does not protect a service that a browser can reach: any
web page the user visits can send requests to `127.0.0.1`. `docs/PROJECT.md`
requires session and request protection for hosted database access and for
native filesystem operations.

Two facts from Phase 0 shape the design (N09, L03 in
[RESULTS.md](../../phase0/RESULTS.md)). A browser cannot set headers on a
WebSocket handshake, so Bolt cannot carry a session header. And the URL
printed on the console must be enough to open the application by hand, on
this machine or through a forwarded port.

## Decision

**Session token.** Each run generates a random session token. The URL
printed on the console and the URL passed to the browser launcher are the
same, and carry the token in the fragment, for example
`http://127.0.0.1:8080/#token=…`. The token is valid for the life of the
process, so the printed URL can be reopened.

**In the browser.** The page reads the token from the fragment, stores it
in `localStorage`, and removes it from the address bar. Later tabs on the
same origin use the stored token. A token from an earlier process is
rejected, and the page asks the user to open the newly printed URL. Cookies
are not used.

**On requests.** The native endpoints under `/relateviz/` and the forwarded
`/db/` path require the token in a custom request header. Static assets are
public. The front server refuses requests whose `Origin` is not its own, and
does not answer cross-origin preflights.

**Database credentials.** For a local store, the native host generates a
database user and a random password for each run and enables upstream
authentication on every listener, including the private ones. Only the
token-protected session endpoint returns these credentials. The page uses
them for Bolt authentication and HTTP Basic authentication. When additional
`--http` or `--bolt` listeners are requested, the credentials are printed
with the listener addresses so other clients can use them. The native host
generates the credentials itself and writes no credential file beside the
store.

## Alternatives

- **Send the token only to the browser launcher and print a plain URL with
  a separate login code.** Not meaningfully safer: the launcher's command
  line is visible in the process list either way, and it adds a second login
  path for manual opening.
- **Do not print a token at all.** The printed URL would be useless for
  manual opening and for remote use where the launcher fails.
- **A session cookie.** A cookie for a host is sent to every port on that
  host. Two RelateViz instances would collide, and the session would be sent
  to unrelated local services.
- **The token in the query string.** It would be sent to the server and
  appear in request logs and `Referer` headers. A fragment is never sent.
- **Session token for Bolt in a WebSocket subprotocol or the URL.** The
  browser driver controls the handshake and offers neither.
- **Upstream's generated token.** Upstream's credential resolver, which
  `relate serve` uses when no `--auth` is given, generates a token and keeps
  it in a `<store>.auth-token` file beside the store for reuse on restart.
  That is a file the user did not ask for beside their store, and a new
  credential for each run is enough
  ([issue #11](https://github.com/zafnz/relateviz/issues/11),
  [evidence](../../phase0/investigations/11-session-auth/README.md)).

## Consequences

Anyone who can read the process output can open the session. Sharing or
logging that output is the user's responsibility, as with other local tools
that print an access URL. Agreed with the maintainers, December 2026. This
reverses the Phase 0 plan's instruction not to put tokens in printed URLs.

`localStorage` is scoped to the full origin including the port, so
instances on different ports do not interfere. Clearing site data, or
opening the application in another browser profile, needs the printed URL
again.

Embedded Bolt is protected by the host allowlist
([ADR-0008](0008-host-allowlist.md)) and the generated database password,
not by the session token. Scripts running in the page can read the token
and the credentials, so the application must not load third-party scripts
at runtime.

For a direct database connection, the browser uses the selected server’s
credentials. The native session token stays on the UI origin.

## Verification

Phase 0 N09 and L03 passed. In V2:

1. Native and `/db/` endpoints answer 401 without the token and with a
   wrong one, and 403 with the right token and a foreign `Origin`.
2. A page on another origin cannot create a node, nor, from V4, write a
   sidecar.
3. The token appears once in the process output, is absent from the address
   bar after load, and never appears in a request URL.
4. A second tab opened without the fragment connects; a tab holding a token
   from an earlier process is told to use the new URL.
5. Bolt and HTTP logins with wrong database credentials are refused on the
   public port and on any additional listener.
6. Opening a directory store and a `.rl` file, with and without additional
   listeners, leaves no credential file beside the store.
