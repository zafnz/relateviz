---
type: adr
area: security
date: 2026-12-05
name: 0007-session-authentication
status: proposed
tags:
  - security
  - session
title: Authenticate the browser and its database connections with a fragment token
---

# ADR-0007 — Authenticate the browser and its database connections with a fragment token

## Context

Loopback binding does not protect a service that a browser can reach: any
web page the user visits can send requests to `127.0.0.1`. `docs/PROJECT.md`
requires session and request protection for hosted database access and for
native filesystem operations.

Two facts from Phase 0 shape the design (N09, L03 in
[RESULTS.md](../../investigations/phase0/RESULTS.md)). A browser cannot set headers on a
WebSocket handshake, so Bolt cannot carry a session header. And the URL
printed on the console must be enough to open the application by hand, on
this machine or through a forwarded port.

The front server's own checks are not enough for the database. The UI's
database traffic is handed to upstream in-process
([ADR-0002](0002-single-port-front-server.md)), but the public port's Bolt
WebSocket cannot carry the session header, and a local client that sends no
`Origin` passes the front server's origin check. Without database
authentication, such a client could run queries
([issue #10](https://github.com/zafnz/relateviz/issues/10)).

Upstream lets the host supply its own authenticator on both transports.
HTTP accepts its credential as Bearer authentication or as the password of
Basic authentication. Bolt accepts it only as the password of `basic`
authentication, which Relate
[ADR-0428](https://github.com/relatedb/relate/blob/main/docs/adr/0428-embeddable-http-query-api.md)
documents but the Bolt specification does not
([issue #11](https://github.com/zafnz/relateviz/issues/11)).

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

**On requests.** The native endpoints under `/relateviz/` require the token
in a custom request header, and the `/db/` path requires it as the
database credential (below). Static assets are public. The front server
refuses requests whose `Origin` is not its own, and does not answer
cross-origin preflights.

**Database credentials.** For a local store, the session token is also the
credential for the UI's database connections. The native host gives
upstream an authenticator that accepts only the token. The page sends it as
Bearer authentication on `/db/` and as the password of Bolt `basic`
authentication, with any user name.

When additional `--http` or `--bolt` listeners are requested, the native
host generates a separate database user and random password for the run,
enables upstream authentication with them on those listeners, and prints
them with the listener addresses so other clients can use them. Those
listeners do not accept the session token.

The native host generates every credential itself and writes no credential
file beside the store.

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
- **A generated database user and password for the UI as well,** as the
  Phase 0 prototype had. The page would hold two secrets, and a session
  endpoint would have to hand the second one out. The token is accepted on
  both transports and loses nothing RelateViz uses
  ([issue #11](https://github.com/zafnz/relateviz/issues/11)).
- **The session token on the optional listeners too.** The credential
  printed for other clients would then open the UI and its native
  endpoints. With separate credentials, a client given only the database
  credentials cannot.
- **Bolt `bearer` authentication.** Upstream refuses the `bearer` and `none`
  schemes when the host supplies the authenticator.
- **Upstream's generated token.** Upstream's credential resolver, which
  `relate serve` uses when no `--auth` is given, generates a token and keeps
  it in a `<store>.auth-token` file beside the store for reuse on restart.
  That is a file the user did not ask for beside their store, and a new
  credential for each run is enough
  ([issue #11](https://github.com/zafnz/relateviz/issues/11),
  [evidence](../../investigations/11-session-auth/README.md)).

## Consequences

Anyone who can read the process output can open the session. Sharing or
logging that output is the user's responsibility, as with other local tools
that print an access URL. Agreed with the maintainers, December 2026. This
reverses the Phase 0 plan's instruction not to put tokens in printed URLs.

`localStorage` is scoped to the full origin including the port, so
instances on different ports do not interfere. Clearing site data, or
opening the application in another browser profile, needs the printed URL
again.

Through the public port, both transports are protected by the session
token and the host allowlist ([ADR-0008](0008-host-allowlist.md)). Scripts
running in the page can read the token, so the application must not load
third-party scripts at runtime.

With the host's authenticator, upstream records no user name for a Bolt
session: `dbms.showCurrentUser()` reports the placeholder `relate`, and
`SHOW TRANSACTIONS` shows an empty `username`. RelateViz uses neither.

RelateViz relies on Bolt behaviour that only an upstream ADR documents
(agreed with the maintainers, December 2026). If upstream changes it, the
fallback is a generated database password for the UI's Bolt connections.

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
5. Bolt and HTTP logins with the session token succeed on the public port,
   and with a wrong token are refused. The session token is refused on
   `--http` and `--bolt`, and their printed credentials are refused on the
   public port.
6. Opening a directory store and a `.rl` file, with and without additional
   listeners, leaves no credential file beside the store.
