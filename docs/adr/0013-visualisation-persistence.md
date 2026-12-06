---
type: adr
area: persistence
date: 2026-12-05
name: 0013-visualisation-persistence
status: proposed
tags:
  - visualisation
  - ontology
  - sidecar
title: Persist visualisation settings only to a destination the user chose
---

# ADR-0013 — Persist visualisation settings only to a destination the user chose

> **Deferred to V4.** This design is not needed for V2 and is being further investigated in [issue #18](https://github.com/zafnz/relateviz/issues/18).

## Context

`docs/PROJECT.md` section 5 names three places for visualisation settings:
memory, a JSON sidecar file, and a namespaced extension in the database's
stored ontology, the last subject to Phase 0. It requires that saving
presentation settings never alters enforcement and never adds
application-specific data to the graph.

Phase 0 confirmed that ontology extensions are preserved, with nested
values and other tools' metadata, across reopen and on both transports;
that a document holding only metadata and no node or relationship
definitions is accepted; and that changing an extension leaves the graph
type, constraints, indexes and data untouched. It also found that Relate
stores the document in a canonical form that differs from what was sent
(S01, S02, O01, O02 in [RESULTS.md](../../investigations/phase0/RESULTS.md)).

## Decision

The destinations are:

- **Memory:** always available; nothing is written.
- **Sidecar file:** through the native host
  ([ADR-0014](0014-sidecar-files.md)), or by import and export in the
  browser when there is no native host.
- **Ontology extension:** a `relateviz` extension in the stored ontology
  document, available when the server has ontology support enabled and the
  database is writable.

**Which configuration is active.** An explicitly selected sidecar wins.
Otherwise an existing adjacent sidecar wins over a configuration in the
ontology. Otherwise the ontology configuration is used, and otherwise the
built-in defaults. The active source is shown to the user, and sources are
never merged.

**Where a change is saved.** A change is saved back to the active
configuration's own location. When there is no active writable destination,
the first change asks the user to choose among the destinations available
in the current mode, and nothing persistent is written until they choose.
Choosing memory, or cancelling, writes nothing. Writable database access is
not consent: a presentation change never creates a sidecar or an ontology
document by itself. When the active configuration is in a read-only
database, the application offers a sidecar or memory.

**Saving to the ontology.** The application reads the stored document,
changes only the `relateviz` extensions in it, and stores the result. It
always starts from the document as the database returns it, never from a
copy it sent earlier. It preserves everything else in the document,
including other tools' extensions. It never applies the ontology as part of
a presentation save ([ADR-0015](0015-schema-sources.md)). For a database
with no ontology, and only when the user chose this destination, it stores
a metadata-only document; it does not synthesise definitions from observed
data.

The format of the settings themselves is designed in V4 and is not part of
this decision.

## Alternatives

- **Default to a sidecar when nothing exists.** A file would appear beside
  the user's database without being asked for.
- **Default to the ontology on a writable database.** A styling change
  would modify the database, and would create an ontology where there was
  none.
- **Store settings as nodes or properties in the graph.** They would appear
  in ordinary queries and counts.
- **Merge a sidecar with an ontology configuration.** The result would have
  no single place to save back to.

## Consequences

Presentation changes are safe on any database, including read-only ones,
and the user always knows where they are kept. The first change on a
database with no configuration costs one prompt.

Ontology storage depends on a Relate preview feature. Where it is not
enabled the destination is simply not offered. A static deployment has no
sidecar access and uses import and export instead.

Two users saving ontology extensions at the same time can overwrite each
other, since a save replaces the whole document. Reading immediately before
writing narrows this but does not remove it.

## Verification

Phase 0 S01, S02, O01 and O02 passed. In V4:

1. For each row of the destination table in the Phase 0 plan, the
   application writes to the expected place or to none.
2. After a presentation save to the ontology, the rest of the document, the
   graph type, constraints, indexes and entity counts are unchanged, and
   the save issued no apply.
3. An extension survives reopening the store and reads back identically
   over both transports.
4. With ontology support disabled on the server, the ontology destination
   is not offered and is not mistaken for an empty ontology.
