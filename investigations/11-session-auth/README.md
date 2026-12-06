# Issue #11: the session token as the database credential

Experiment for [issue #11](https://github.com/zafnz/relateviz/issues/11).
It checks whether the RelateViz session token can be the database
credential through upstream's `AuthConfig::Custom` (Relate ADR-0428), what
that loses compared with the generated user and password of
[ADR-0007](../../docs/adr/0007-session-authentication.md), which files
each credential path writes beside the store, and the origin policy and
caps of the optional `--http` and `--bolt` listeners
([ADR-0008](../../docs/adr/0008-host-allowlist.md)).

Tested against Relate `main` at `682272563ce1a125d546cf79f102530ffff7ea70`
(workspace version 1.5.1, not yet tagged), with neo4j-driver 5.28.3 in Node
and in headless Chromium.

## What it does

`src/main.rs` opens one store and serves it with one auth mode:

- `basic`: ADR-0007 as written, `AuthConfig::basic("relateviz", secret)`.
- `custom`: `AuthConfig::Custom` with an `Authenticator` that accepts only
  the session token.
- `resolve`: upstream's `relate_auth::resolve`, which `relate serve` uses
  when no `--auth` is given. Included only to show which path writes a file.

It serves the store in both styles under discussion in
[issue #10](https://github.com/zafnz/relateviz/issues/10):

- `--http`/`--bolt`: upstream accept loops configured as the Phase 0
  prototype configures them (`investigations/phase0/src/embed.rs`): one shared
  process-wide connection cap, `HttpConfig::new(auth)` defaults, and
  `WsConfig::resolve(&[], auth.is_enabled(), 0)`.
- `--handoff-http`/`--handoff-bolt`: the program accepts the connection and
  passes it to `relate_http::serve_connection` or
  `relate_bolt::websocket::serve_websocket`, the in-process path of
  issue #10. Authentication runs inside those functions, so a socket and the
  front server's in-memory pipe behave the same.

`scripts/run-checks.js` drives HTTP requests, a raw Bolt client (so the
Bolt version and the auth token are explicit: the token in HELLO at 4.4, in
LOGON at 5.4), the Node driver over TCP and the browser driver over
WebSocket. It writes [evidence/results.json](evidence/results.json).

## Running

```sh
npm ci
cargo build --release
BIN=$CARGO_TARGET_DIR/release/session-auth RELATE=/path/to/relate \
  NODE_PATH=/path/to/playwright/node_modules timeout 600 node scripts/run-checks.js
```

`RELATE` is a Relate CLI built from the same revision; it is used only for
the reference `relate serve` file check. Playwright with Chromium is a
throwaway install, as in [phase0/README.md](../phase0/README.md#integration-checks).
Stores are created in fresh temporary directories and deleted afterwards.

## Results

Credentials accepted, with the session token `T`. Every path below gives the
same answers on the accept-loop listeners and on the hand-off path, over Bolt
TCP and Bolt WebSocket.

| Presented | `basic` (ADR-0007) | `custom` |
| --- | --- | --- |
| HTTP `Authorization: Basic relateviz:T` | 200 | 200 |
| HTTP `Basic anyone:T`, `Basic :T` | 401 | 200 |
| HTTP `Authorization: Bearer T` | 401 | 200 |
| HTTP wrong secret | 401 after 1 s, `Basic` challenge | 401 after 1 s, `Bearer` challenge |
| HTTP no `Authorization` header | 401, `Basic` challenge | 401, `Bearer` challenge |
| Bolt 4.4 HELLO `basic` `relateviz`/`T` | SUCCESS | SUCCESS |
| Bolt 4.4 HELLO `basic` any principal (including empty)/`T` | Unauthorized | SUCCESS |
| Bolt 5.4 LOGON, same cases | as 4.4 | as 4.4 |
| Bolt `bearer` scheme with `T`, at 4.4 and 5.4 | Unauthorized | Unauthorized |
| Bolt `none` scheme | Unauthorized | Unauthorized |
| Bolt wrong secret | Unauthorized after 1 s, connection closed | the same |
| Browser driver (Bolt 5.4 over WebSocket), `auth.basic('', T)` | Unauthorized | succeeds |
| Browser `fetch` with `Bearer T` or `Basic :T` | 401 | 200 |
| HTTP transaction begun with `Bearer T`, run and committed with `Basic someone:T` | n/a | 201, 200, 200 |

What the engine reports as the user:

| Query | `basic` | `custom` |
| --- | --- | --- |
| `CALL dbms.showCurrentUser()` over Bolt | `relateviz` | `relate` (the documented placeholder) |
| `SHOW TRANSACTIONS` `username` over Bolt | `relateviz` | empty |
| `CALL dbms.showCurrentUser()` over HTTP | `relate` | `relate` |

Files beside the store, after opening a new directory store and a new `.rl`
file and writing to each:

| Credential path | Files in the parent directory |
| --- | --- |
| `basic` (RelateViz-generated password) | the store only |
| `custom` (session token) | the store only |
| `resolve` (upstream generated token) | the store and `<store>.auth-token`, mode 600 |
| `relate serve` without `--auth` | the store and `<store>.auth-token` |
| `relate serve --auth u:p` | the store only |

Optional listeners as the prototype configures them (auth on):

| Request | Result |
| --- | --- |
| HTTP `POST` with no `Origin`, a loopback `Origin`, `https://browser.neo4j.io` or `https://console.neo4j.io` | 200 |
| HTTP `POST` with `Origin: https://evil.example` | 403 |
| HTTP `POST` with `Host: evil.example` and no `Origin` | 200: upstream does not check `Host` |
| CORS preflight from a loopback or hosted Neo4j origin | 204, origin echoed, `Authorization` allowed |
| Bolt WebSocket upgrade with no `Origin`, loopback, Browser or Console | 101 |
| Bolt WebSocket upgrade with a foreign `Origin` (any `Host`) | 403 |
| Bolt WebSocket upgrade with a foreign `Host` and no `Origin` | 101 |
| WebSocket sessions with the shared cap at 8 and the WebSocket cap at 0 | 8 open, the rest closed at accept; the HTTP listener sharing the cap is refused meanwhile |

## Findings

1. **`AuthConfig::Custom` works on both transports.** The browser can use
   the session token as its only database credential: `Authorization:
   Bearer` (or a Basic password) on HTTP, and the password of a `basic`
   auth token on Bolt, in the HELLO at 4.4 and in LOGON at 5.4. The
   principal is ignored. Results are identical on the accept-loop listeners
   and on the in-process hand-off, so the answer holds for both designs in
   issue #10.
2. **The Bolt behaviour is documented only in the ADR.** Relate ADR-0428
   (accepted) item 4 says Bolt's HELLO adapter calls the same
   `Authenticator`. Relate's Bolt specification does not mention `Custom`,
   that only the `basic` scheme is accepted (a `bearer` token is refused),
   or that LOGON at 5.4 takes the same path.
3. **Little is lost.** Over Bolt, `dbms.showCurrentUser()` reports the
   placeholder `relate` instead of `relateviz`, and `SHOW TRANSACTIONS`
   shows an empty user. HTTP never reports a user in either mode. The
   Phase 0 page and the specification use neither. HTTP transaction owner
   scoping is not lost: `Basic` records no owner, and `Custom` records the
   one owner the host returns.
4. **What it removes:** the per-run user and password, the session
   endpoint that hands them to the page, and a second secret in the page.
5. **Optional listeners.** Their clients need a credential printed on the
   console. If it were the session token, a client given only the database
   credential could also open the UI and its native endpoints. Each
   listener takes its own `AuthConfig`, so the optional listeners can keep a
   separate generated user and password while the UI path uses the token.
6. **No file beside the store** on either RelateViz path. Only upstream's
   resolver (`relate_auth::resolve`, used by `relate serve` without
   `--auth`) writes `<store>.auth-token`; RelateViz builds its
   `AuthConfig` directly and never calls it.
7. **Optional listeners' browser policy.** Upstream checks `Origin`, not
   `Host`: a foreign `Origin` is refused on state-changing HTTP requests
   and on WebSocket upgrades; a request without `Origin` passes. By
   default (auth on) the hosted Neo4j Browser and Console are allowed. The
   prototype sets no WebSocket session cap; the only bound is the one
   process-wide accept cap, shared with the UI's private listeners.
