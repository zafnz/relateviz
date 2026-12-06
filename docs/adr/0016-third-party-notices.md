---
type: adr
area: release
date: 2026-12-05
name: 0016-third-party-notices
status: proposed
tags:
  - licensing
  - release
title: Ship a generated third-party notices file, following upstream Relate
---

# ADR-0016 — Ship a generated third-party notices file, following upstream Relate

## Context

RelateViz is Apache-2.0 and is distributed as one executable that contains
its Rust dependencies, the Relate engine and servers, and the web
application with its bundled JavaScript libraries. Many of those licences
require their text and copyright notices to accompany a binary
distribution. Phase 0 checked that every dependency's licence is compatible
with Apache-2.0, and noted that the minified JavaScript builds carry no
licence header, but produced no notices file
([RESULTS.md](../../investigations/phase0/RESULTS.md), "Other findings").

Upstream Relate already solves the Rust half of this. It commits a
`THIRDPARTY-NOTICES.md` generated with `cargo-about` from the crates that
ship, keeps the list of accepted licences in one place in `deny.toml`,
checks that list with `cargo-deny`, and checks the committed file for drift
in CI and at release.

## Decision

Follow the upstream approach:

- Commit a generated `THIRDPARTY-NOTICES.md` at the repository root. It
  lists every third-party component that ships in the executable, grouped
  by licence, with each licence's text and each component's copyright
  notices. It is never edited by hand.
- Generate the Rust part with `cargo-about` from the shipped dependency
  closure of the executable, excluding development dependencies.
- Keep the accepted licences in `deny.toml` as the single list, enforced
  with `cargo-deny`. Adding a licence to it is a deliberate change; anything
  copyleft or non-commercial is raised with the maintainers first.
- Cover the bundled JavaScript libraries in the same file.
- Regenerate the file in any change that alters what ships, and check it
  for drift in CI.
- Every release ships the file with the executable.

Upstream's generator script is Apache-2.0 and may be adapted, keeping its
attribution, where that is simpler than writing one.

## Alternatives

- **Maintain the file by hand.** The dependency closure has several hundred
  crates and changes with every lockfile update.
- **Generate at release time only, without committing.** A licence problem
  would surface at release instead of in the change that introduced it, and
  reviewers could not see the effect of a dependency change.
- **Embed the notices in the executable and print them on request.**
  Possible in addition, and worth considering, but a file beside the release
  is what upstream does and is sufficient.
- **Per-file licence headers in the bundled JavaScript only.** This would
  not cover the Rust crates, and minified builds drop the headers.

## Consequences

`cargo-about` and `cargo-deny` become required tools for anyone changing
dependencies, and for CI. Under the development-environment rules they are
added, with pinned versions, to the container image and to
`docs/development-environment.md` in the change that introduces them.
Adapting upstream's script would also require Python; a generator that
needs only the two Cargo tools avoids that and is preferred if it is
practical.

How the JavaScript part is generated depends on the frontend toolchain,
which is not yet decided. Until then it can be a short hand-maintained list
that the generator includes, since the bundled libraries are few.

A dependency whose licence is not on the accepted list fails the check and
needs a decision before it can be added.

## Verification

1. The generator run on a clean checkout reproduces the committed file
   exactly.
2. Every crate in the release build's dependency closure, and every bundled
   JavaScript library, appears in the file with a licence text.
3. Adding a dependency without regenerating makes the CI check report
   drift; adding one with a licence outside the accepted list makes it
   fail.
4. A release archive contains the file.
