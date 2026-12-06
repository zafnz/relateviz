---
type: adr
area: web
date: 2026-12-05
name: 0015-schema-sources
status: accepted
status_note: >-
  Accepted for V2, agreed with the maintainers, December 2026. The editing
  design for V5 (the rules under "Changes follow the same separation", the
  related alternatives and consequences, and Verification items 3 to 6) is
  provisional: issue #19 may replace it with a new ADR that partly
  supersedes this one.
tags:
  - schema
  - ontology
  - graph-type
title: Treat observed structure, enforced graph type and stored ontology as independent
---

# ADR-0015 — Treat observed structure, enforced graph type and stored ontology as independent

> **V5 part provisional.** Reading the three sources is part of V2 and is accepted. The design for editing the ontology and the enforced schema is not needed for V2; it is accepted as provisional and is being further investigated in [issue #19](https://github.com/zafnz/relateviz/issues/19).

## Context

A Relate database can describe its structure in three ways: what the data
happens to contain, what the database enforces, and what a stored ontology
document declares. `docs/PROJECT.md` requires the explorer (V2) to keep
these distinguishable and the ontology and schema editor (V5) to show how
they relate, without implying that every declaration is enforced.

Phase 0 established how they behave (D01–D13, O01–O07 in
[RESULTS.md](../../investigations/phase0/RESULTS.md)):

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

The ontology procedures are a Relate preview feature, enabled per
database: by a `relate.yaml` at the store's root, by the `RELATE_PREVIEW`
environment variable, or by the program that opens the store (Relate
[ADR-0719](https://github.com/relatedb/relate/blob/main/docs/adr/0719-store-committed-config-file.md)). While it is
enabled, `dbms.listCapabilities()` returns an `ontology.supported.version`
row and `SHOW PROCEDURES` lists the `db.ontology.*` procedures; while it is
disabled both omit them, and calling a procedure fails with a preview
error ([ADR-0741](https://github.com/relatedb/relate/blob/main/docs/adr/0741-ontology-capability-row.md),
[ADR-0378](https://github.com/relatedb/relate/blob/main/docs/adr/0378-ontology-procedures-preview-gate.md)). `SHOW DATABASES` also lists a `system_ontologies` database while
support is enabled, and every query there is refused
([ADR-0593](https://github.com/relatedb/relate/blob/main/docs/adr/0593-system-ontologies-visibility-preview-gate.md)). Each way of enabling
support behaved the same over both transports, from `relate serve` and from
an embedded store
([issue #16](https://github.com/zafnz/relateviz/issues/16)).

The upstream discovery procedures report what the data contains:
`db.labels()`, `db.relationshipTypes()` and `db.propertyKeys()` omit names
used only by an index or constraint or by deleted data.
`db.schema.visualization()` with no argument adds every combination of a
relationship type's start and end labels, including ones not in the data;
`db.schema.visualization(false)` returns only the observed combinations.
Its virtual nodes also carry the indexes and constraints on their label,
but not those on relationships or on labels with no data (Relate's
`docs/reference/cypher-syntax.md`,
[ADR-0187](https://github.com/relatedb/relate/blob/main/docs/adr/0187-viz-relationship-name-property.md)).

## Decision

The application models three separate things and never derives one from
another silently:

- **Observed structure:** labels, types, property keys, property presence
  and endpoint combinations found in the data, with counts. Endpoint
  combinations come from `db.schema.visualization(false)`, never from the
  form without an argument.
- **Enforced schema:** the current graph type, constraints and indexes, read
  with `SHOW CURRENT GRAPH TYPE`, `SHOW CONSTRAINTS` and `SHOW INDEXES`. The
  indexes and constraints that `db.schema.visualization` attaches to its
  virtual nodes belong to this source, not to observed structure.
- **Stored ontology:** the document, in one of three states: absent,
  present, or unavailable because the database does not offer it.
  Availability is detected per database from the `ontology.supported.version`
  row of `dbms.listCapabilities()`, not from an error message. Unavailable
  is never shown as absent. The ontology is read only through the
  `db.ontology.*` procedures on the user database; the `system_ontologies`
  database is not browsed.

For a store that RelateViz opens, ontology support comes from the store's
own `relate.yaml`, from `RELATE_PREVIEW`, or from an explicit RelateViz
option passed through to Relate, as the Phase 0 prototype's `--preview`
does. RelateViz does not enable it by itself.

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
- **Support Markdown vault stores in V2.** Opening a vault for the first
  time writes Relate's files into the user's notes folder. Edits reach the
  notes only at a checkpoint, which RelateViz does not take on exit
  ([ADR-0006](0006-process-lifecycle.md)). A write that leaves a node
  without its key can make every later checkpoint fail
  ([issue #32](https://github.com/zafnz/relateviz/issues/32)).

## Consequences

The explorer needs three sets of discovery queries and a clear visual
distinction between them. Users can see when declaration and enforcement
disagree, which is a state Relate permits.

Applying an ontology is potentially destructive and cannot be previewed by
the database. The confirmation step and the comparison with existing
constraints are the only safeguards, alongside the advice in
`docs/PROJECT.md` to back up first.

Markdown vault stores are not supported in V2 (agreed with the maintainers,
December 2026, [issue #16](https://github.com/zafnz/relateviz/issues/16)).
RelateViz does not offer the option that initialises a vault, and vaults
are neither tested nor documented. A vault that another program has already
initialised opens like any directory store. If it has a committed ontology
file, that file is enforced and the ontology cannot be stored or dropped
([ADR-0649](https://github.com/relatedb/relate/blob/main/docs/adr/0649-vault-committed-ontology-file.md));
the V4 and V5 designs cover that case
([issue #18](https://github.com/zafnz/relateviz/issues/18),
[issue #19](https://github.com/zafnz/relateviz/issues/19)).

The "previous document" is held only for the session. After a failed apply
in an earlier session, the application can show the mismatch but cannot
offer the earlier document.

At the tested Relate release, an ontology whose relationship ends at a node
with no properties is accepted when stored and fails when applied with an
unhelpful error. This is reported upstream
([relate-bugs.md](../../investigations/phase0/relate-bugs.md)); the application reports the
server's error and builds no workaround.

## Verification

Phase 0 D01–D13 and O01–O07 passed, and D01–D13 passed again on the
Relate revision tested for issue #16. On both transports and against
disposable stores, in V2:

1. On a store with data, a constraint, an index and no ontology, the three
   sources are populated independently and the ontology shows as absent.
   With ontology support disabled it shows as unavailable, detected from
   the capability row, and `system_ontologies` is not offered for
   browsing.
2. A relationship type whose start and end labels have unobserved
   combinations shows only the observed ones, and a relationship index
   appears in the enforced schema.

In V5:

3. Storing, replacing and dropping the ontology leaves the graph type,
   constraints, indexes and data unchanged.
4. Applying a compatible ontology lists, before confirmation, the
   separately created constraint that will be dropped.
5. Applying an incompatible ontology leaves enforcement and data unchanged,
   shows the mismatch, and restoring the previous document works.
6. A direct graph type change leaves the stored ontology unchanged.
