---
type: adr
area: web
date: 2026-12-05
name: 0015-schema-sources
status: proposed
tags:
  - schema
  - ontology
  - graph-type
title: Treat observed structure, enforced graph type and stored ontology as independent
---

# ADR-0015 — Treat observed structure, enforced graph type and stored ontology as independent

> **Partly deferred to V5.** Reading the three sources is part of V2. The design for editing the ontology and the enforced schema is not needed for V2 and is being further investigated in [issue #19](https://github.com/zafnz/relateviz/issues/19).

## Context

A Relate database can describe its structure in three ways: what the data
happens to contain, what the database enforces, and what a stored ontology
document declares. `docs/PROJECT.md` requires the explorer (V2) to keep
these distinguishable and the ontology and schema editor (V5) to show how
they relate, without implying that every declaration is enforced.

Phase 0 established how they behave (D01–D13, O01–O07 in
[RESULTS.md](../../phase0/RESULTS.md)):

- The stored ontology is a document. Storing, replacing or removing it
  changes no enforcement.
- Applying the ontology replaces the whole current graph type. In testing
  this dropped a uniqueness constraint the user had created separately; an
  independently created index stayed.
- A document can be stored that cannot be applied. A failed apply leaves
  the previous graph type in force and the data unchanged, but the stored
  document is now the rejected proposal.
- There is no dry run or validate procedure.
- The graph type can be changed directly with DDL, which leaves the stored
  ontology unchanged.
- The ontology procedures are a preview feature. With it disabled, reading
  the ontology fails with an error recognisable only by its message.

## Decision

The application models three separate things and never derives one from
another silently:

- **Observed structure:** labels, types, property keys, property presence
  and endpoint combinations found in the data, with counts.
- **Enforced schema:** the current graph type, constraints and indexes.
- **Stored ontology:** the document, in one of three states: absent,
  present, or unavailable because the server does not offer it. Unavailable
  is never shown as absent.

Each is read with its own queries and shown as its own source. Where the
interface shows them together, each item says which source it came from.

Changes follow the same separation:

- Storing or editing the ontology document changes only the document.
- Applying the ontology is a separate, explicit action that the user
  confirms. Before applying, the application shows that the whole graph
  type will be replaced, including which existing constraints are not in
  the document and will be dropped.
- Because a stored document may fail to apply, the application keeps the
  previously stored document for the session, shows when the stored
  ontology and the enforced graph type differ, and offers to restore the
  previous document after a failed apply.
- Direct changes to the graph type, constraints and indexes are made with
  DDL and do not touch the stored ontology.
- Nothing is applied as a side effect of another action. In particular,
  saving presentation settings never applies
  ([ADR-0013](0013-visualisation-persistence.md)).

## Alternatives

- **One merged schema view.** Simpler to look at, but it would present
  declared or merely observed structure as if it were enforced.
- **Apply automatically after every ontology edit.** An edit to a
  description could drop constraints or be refused by existing data.
- **Simulate a dry run in the application.** RelateViz would have to
  re-implement Relate's conversion and validation, and would be wrong
  whenever they change. The need for a real dry run can be raised upstream.
- **Keep the ontology in step when the graph type is changed directly.**
  The two do not map one-to-one, so the application would be inventing
  ontology content.

## Consequences

The explorer needs three sets of discovery queries and a clear visual
distinction between them. Users can see when declaration and enforcement
disagree, which is a state Relate permits.

Applying an ontology is potentially destructive and cannot be previewed by
the database. The confirmation step and the comparison with existing
constraints are the only safeguards, alongside the advice in
`docs/PROJECT.md` to back up first.

The "previous document" is held only for the session. After a failed apply
in an earlier session, the application can show the mismatch but cannot
offer the earlier document.

At the tested Relate release, an ontology whose relationship ends at a node
with no properties is accepted when stored and fails when applied with an
unhelpful error. This is reported upstream
([relate-bugs.md](../../phase0/relate-bugs.md)); the application reports the
server's error and builds no workaround.

## Verification

Phase 0 D01–D13 and O01–O07 passed. On both transports and against
disposable stores, in V2:

1. On a store with data, a constraint, an index and no ontology, the three
   sources are populated independently and the ontology shows as absent.
   With ontology support disabled it shows as unavailable.

In V5:

2. Storing, replacing and dropping the ontology leaves the graph type,
   constraints, indexes and data unchanged.
3. Applying a compatible ontology lists, before confirmation, the
   separately created constraint that will be dropped.
4. Applying an incompatible ontology leaves enforcement and data unchanged,
   shows the mismatch, and restoring the previous document works.
5. A direct graph type change leaves the stored ontology unchanged.
