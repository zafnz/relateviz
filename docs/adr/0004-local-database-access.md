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
reversed default (N02, M11 in [RESULTS.md](../../investigations/phase0/RESULTS.md)).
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
- A writable open is refused while another process has the store open
  writable. A `.rl` file store is refused while any other process has it
  open, in either access mode.
- `--read-only` on a directory store works while another process writes to
  it. RelateViz serves the database as it was when it opened it.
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
- **Follow a writer's changes (upstream `OpenMode::Follow`, the CLI's
  `--read-only=live`).** It works embedded, on directory stores only: a
  writer's commit reaches both transports within about 60 ms
  ([#12](https://github.com/zafnz/relateviz/issues/12)). Live following is
  listed as a later idea in `docs/WISHLIST.md`, so V2 offers only the
  snapshot. Adding it later maps one more value of the read-only option to
  this mode.
- **Ephemeral open (upstream `OpenMode::Ephemeral`).** It serves the same
  frozen snapshot as `--read-only` but holds no lock once loaded, so a writer
  can open a `.rl` file while RelateViz shows it. It still cannot load a
  `.rl` file that a writer holds, and for directory stores it adds nothing
  over `--read-only`. Not needed for V2.
- **Per-request read access mode instead of `--read-only`.** Bolt sessions
  and HTTP transactions can ask for read access, and the database then
  refuses writes and schema changes. HTTP auto-commit requests ignore it, so
  it cannot replace a store-level `--read-only`. It remains an option for a
  later read mode on a writable session.

## Consequences

A user who wants protection from accidental edits must ask for it with
`--read-only`. The UI shows the access mode of the session so that the
default is visible.

`--read-only` on a directory store shows a snapshot: changes another
process makes after RelateViz opened the database appear only after it is
reopened. On a `.rl` file store, `--read-only` still locks the file, so
RelateViz cannot open one that another process is writing to, and a writer
cannot open one that RelateViz is showing.

A read-only open never changes the store on disk. A writable open can,
even if no query runs ([#12](https://github.com/zafnz/relateviz/issues/12)).
These are upstream behaviours that every writable Relate client shares:

- A store in an older format is rewritten in the current format. Older
  Relate releases then refuse it: a store written by Relate v1.5.0 no longer
  opens in v1.5.0 once the release RelateViz pins has opened it read-write.
- A store with legacy marker files or a legacy sidecar directory is adopted
  by renaming them. A read-only open refuses such a store until something
  has opened it writable once, and the refusal says so.
- A `relate.yaml` beside a `.rl` file is imported into the file and renamed
  to `relate.loaded.yaml`. Its settings, such as preview features, then
  apply to that store from then on. The first `.rl` file in the directory
  opened writable consumes it.

`docs/PROJECT.md` section 4.1 is updated in the same change as this ADR to
state the read-write default.

This decision covers local stores only. For remote targets the server's
authentication decides what is permitted.

## Verification

Phase 0 N02, M11 and M12 passed. The experiment for
[#12](https://github.com/zafnz/relateviz/issues/12)
(`investigations/12-store-access/`) confirmed the access rules and
side effects above on the Relate revision RelateViz will pin. In V2, against
disposable stores only:

1. An existing file store and directory store accept a write without flags.
2. With `--read-only`, the session reports read-only and a write through
   each transport fails with the database's read-only error.
3. A missing path without `--create`, `--create` on an existing path,
   `--read-only --create`, a store another process has open writable, and a
   `.rl` file another process has open read-only each exit non-zero with a
   one-line reason and create or change nothing.
4. A database made with `--create` exists after exit and reopens with the
   reference CLI.
5. With `relate serve` writing to a directory store, `--read-only` opens it,
   shows the data as at open and refuses a write on each transport, and a
   writable open is refused. A writable open succeeds beside a read-only
   holder.
6. A `--read-only` open of a store written by the previous Relate release,
   and of a `.rl` file with a `relate.yaml` beside it, leaves every file
   unchanged.
