---
type: adr
area: native
date: 2026-12-05
name: 0006-process-lifecycle
status: proposed
tags:
  - lifecycle
  - cli
title: Track browser tabs with one streaming heartbeat per tab
---

# ADR-0006 — Track browser tabs with one streaming heartbeat per tab

## Context

`docs/PROJECT.md` requires the executable to stay running while at least one
application tab is connected, to exit after the last one closes, to tolerate
reloads and short interruptions, and to honour `--keep-alive`. Tabs must
also notice when the native host has gone. The mechanism has to survive
background tabs, whose timers browsers slow down, and forwarded connections.

## Decision

Each tab holds one long-lived streaming response from the native heartbeat
endpoint open for as long as it is loaded. The native host counts open
heartbeat responses; a response that ends, for any reason, is one tab fewer.

The process exits when:

- no tab has connected within a startup grace period after launch; or
- no tab has been connected for a disconnect grace period.

`--keep-alive` disables both exits. Additional database listeners do not
change this: without `--keep-alive` the process exits after the last tab
even if `--http` or `--bolt` listeners are in use.

Every exit, including one on SIGINT or SIGTERM, ends the process without a
final database checkpoint ([ADR-0003](0003-embedded-relate-servers.md)).

A tab whose heartbeat ends first shows that the connection was interrupted
and retries. If the host does not come back, it shows a disconnected state
and stops presenting the database as available.

The grace periods are internal settings that tests can shorten. V2 starts
from the values the prototype used (15 seconds after the last tab, 120
seconds at startup) and may tune them without a new ADR.

## Alternatives

- **Periodic heartbeat requests from the page.** Browsers throttle timers in
  background tabs, so a quiet tab would look closed, and the host would
  learn of a closed tab only after a timeout.
- **A WebSocket for lifecycle.** The front server treats every WebSocket
  upgrade as Bolt ([ADR-0002](0002-single-port-front-server.md)); a
  streaming HTTP response needs no second kind of upgrade.
- **Exit when the page announces it is unloading.** Unload notifications are
  unreliable and cannot tell a reload from a close.

## Consequences

Tab counting needs no timers in the page, and a closed tab is noticed as
soon as its connection drops. A reload is a brief gap that the disconnect
grace period absorbs.

An intermediary that buffers or cuts idle streaming responses would look
like a closed tab. The heartbeat therefore sends data regularly, and the
grace period covers reconnection.

A tab left open keeps the process, and the store lock, alive indefinitely.

Exit does not wait for the database. On a store of 1,000,000 nodes a final
checkpoint after writes would have added about 2 seconds, with no gain at
the next open ([issue #13](https://github.com/zafnz/relateviz/issues/13)).

## Verification

Phase 0 L03 passed, and L02 showed the heartbeat working through VS Code
port forwarding. In V2:

1. With no tab, the process exits after the startup grace period.
2. With two tabs, closing one keeps the process alive; reloading the last
   keeps it alive; closing the last exits after the disconnect grace period.
3. An interruption shorter than the grace period recovers without exit.
4. After Ctrl+C, an open tab shows the disconnected state, and the store
   can be reopened with every committed change.
5. With `--keep-alive`, the process stays up with no tab and a new tab
   connects.
6. Leave a tab in the background for longer than the disconnect grace
   period and confirm the process is still running.
