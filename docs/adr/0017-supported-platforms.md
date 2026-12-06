---
type: adr
area: release
date: 2026-12-05
name: 0017-supported-platforms
status: accepted
tags:
  - platforms
  - release
title: Target Linux, macOS and Windows
---

# ADR-0017 — Target Linux, macOS and Windows

## Context

`docs/PROJECT.md` leaves platform support to be determined during
development. Phase 0 built and tested the prototype on one platform only:
Linux on aarch64, with glibc, in a development container. The browser
launcher has fallbacks for macOS and Windows that were written but never
run, and no native build was made for either
([RESULTS.md](../../investigations/phase0/RESULTS.md), "Tested versions and platform").

RelateViz is useful wherever Relate runs and a browser is normally
available.

## Decision

RelateViz targets Linux, macOS and Windows, on the architectures for which
upstream Relate publishes releases. Agreed with the maintainers, December
2026.

A platform counts as **supported** once the executable is built for it in
CI and the native checks pass there: opening and locking stores, the single
port, browser launching and the process lifecycle. Sidecar file handling
joins these checks in V4, when sidecars are implemented
([ADR-0014](0014-sidecar-files.md)).
Until then it is a target, and documentation says which platforms are
supported and which are not yet verified.

Code is written for all three from the start. Platform-specific behaviour
is confined to the places that need it: browser launching, signal and
console handling, and file permission checks.

The browser application supports current versions of the major browser
engines. It has no platform-specific code.

## Alternatives

- **Linux only until V2 ships.** Less work now, but platform assumptions
  would accumulate in the native code and be found late.
- **Support only what the development container can test.** macOS and
  Windows users are a large part of the expected audience.
- **Promise every platform Relate can be compiled for.** Without a
  published upstream release there is no reference server to compare
  against and no evidence the storage engine is exercised there.

## Consequences

CI needs runners for each platform, and release work includes whatever
signing each platform expects before users can run a downloaded executable
without warnings. That is not designed here.

The rule that libraries must build without system packages matters more:
every dependency has to build from source or bundle its native code on all
three platforms.

Known places where behaviour differs and needs checking per platform:

- the default browser launcher, when `$BROWSER` is not set;
- termination: Ctrl+C and console close on Windows, signals elsewhere, and
  that each releases the store lock;
- from V4, the read-only check for sidecar files
  ([ADR-0014](0014-sidecar-files.md));
- binding ports below 1024, which needs privileges on some systems;
- path forms for stores and, from V4, adjacent sidecars, including drive
  letters and trailing separators.

Linux distributions that do not use glibc are not covered until tested.

## Verification

1. CI builds the executable on Linux, macOS and Windows.
2. On each, the native checks listed above pass against disposable stores,
   with no Node.js or Relate executable on `PATH`.
3. On each, the default launcher opens a browser with the printed URL
   intact, and a failed launch leaves the URL usable.
4. The documentation's list of supported platforms matches the platforms
   where these checks pass.
