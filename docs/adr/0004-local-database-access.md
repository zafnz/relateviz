---
type: adr
area: native
date: 2026-12-05
name: 0004-local-database-access
status: proposed
tags:
  - cli
  - storage
title: Open existing local databases read-write and never create one implicitly
---

# ADR-0004 — Open existing local databases read-write and never create one implicitly

## Context

`docs/PROJECT.md` originally made read-only the default for a local database
and required `--write` to change data. The Phase 0 plan reversed that
default before the experiments ran, and the experiments were built on the
reversed default (N02, M11 in [RESULTS.md](../../phase0/RESULTS.md)).
RelateViz is an editor as well as an explorer, and a user who names a
database on the command line expects to be able to run a mutating query
against it.

## Decision

- An existing local database opens **read-write** by default.
- `--read-only` opens it read-only. The store itself enforces this: a write
  through any listener fails in the database, not in the UI.
- `--write` is accepted as an explicit, redundant selection of the default.
- A path that does not exist is an error. Nothing is created.
- `--create` creates a new database and fails if the path already exists.
  It cannot be combined with `--read-only`.
- `:memory:` opens an empty, writable, temporary database.
- A store that another process holds is refused, in either access mode.
- Each refusal exits with a non-zero status and a one-line reason that names
  the path or the conflicting options.

Writable database access is not consent to store presentation settings in
the database; see [ADR-0013](0013-visualisation-persistence.md).

## Alternatives

- **Read-only by default, `--write` to edit.** Safer against accidental
  mutation, but it makes the common case of the editing versions need a flag
  and gives a confusing failure the first time a user runs a write query.
  Agreed with the maintainers, December 2026, that read-write is the
  default.
- **Create a missing database automatically.** A mistyped path would
  silently produce an empty database instead of an error.
- **Serve read-only beside a running writer.** Upstream offers snapshot and
  live read-only modes for this. Phase 0 did not explore them for embedding;
  it remains a candidate for a later version.

## Consequences

A user who wants protection from accidental edits must ask for it with
`--read-only`. The UI shows the access mode of the session so that the
default is visible.

`--read-only` still takes the store lock, so it cannot be used to look at a
database while another process is writing to it.

`docs/PROJECT.md` section 4.1 is updated in the same change as this ADR to
state the read-write default.

This decision covers local stores only. For remote targets the server's
authentication decides what is permitted.

## Verification

Phase 0 N02, M11 and M12 passed. In V2, against disposable stores only:

1. An existing file store and directory store accept a write without flags.
2. With `--read-only`, the session reports read-only and a write through
   each transport fails with the database's read-only error.
3. A missing path without `--create`, `--create` on an existing path,
   `--read-only --create`, and a locked store each exit non-zero with a
   one-line reason and create or change nothing.
4. A database made with `--create` exists after exit and reopens with the
   reference CLI.
