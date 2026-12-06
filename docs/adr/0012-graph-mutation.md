---
type: adr
area: web
date: 2026-12-05
name: 0012-graph-mutation
status: proposed
tags:
  - editing
  - transactions
title: Edit the graph with parameterised Cypher addressed by element ID
---

# ADR-0012 — Edit the graph with parameterised Cypher addressed by element ID

> **Deferred to V3.** This design is not needed for V2 and is being further investigated in [issue #17](https://github.com/zafnz/relateviz/issues/17).

## Context

V3 adds graphical editing of nodes, relationships, labels and properties.
`docs/PROJECT.md` requires dependent changes to be atomic where the
interfaces allow, anticipates that changing a relationship's type or
endpoints may mean recreating it, and rules out a command-history or undo
framework.

Phase 0 confirmed that ordinary Cypher over either transport is enough
(M01–M12 in [RESULTS.md](../../investigations/phase0/RESULTS.md)). Cypher has no statement
that changes a relationship's type or endpoints in place.

## Decision

Every edit is generated Cypher, run through the shared transport interface
of [ADR-0009](0009-dual-transport.md):

- Existing entities are addressed by element ID
  ([ADR-0011](0011-graph-identity.md)), passed as a parameter.
- Property values are parameters, written through the shared value helper
  of [ADR-0010](0010-graph-value-representation.md). User-supplied values
  are never spliced into statement text.
- Labels, relationship types and property keys chosen by the user are
  passed as parameters using Cypher's dynamic identifier syntax, not quoted
  into the statement.
- An edit made of several dependent statements runs in one explicit
  transaction and is committed or rolled back as a whole.

**Changing a relationship's type or endpoints** is a replacement in one
transaction: create the new relationship with the old one's properties,
delete the old one, and return the new relationship. The result has a new
element ID. The application replaces the old entity with the new one in its
view; it does not present the two as the same entity.

**Deleting a node** that still has relationships is refused by the database
unless the delete is a detach delete. The application asks before detaching
and states that the relationships go too.

The database is the authority on what is allowed. The application reports a
refused write, whether read-only access or a constraint violation, with the
server's message, and does not try to predict it by re-implementing the
rule.

## Alternatives

- **Quote user-chosen identifiers into the statement with backticks.**
  It works, including for names containing a backtick, but every call site
  would need correct escaping. Dynamic identifiers remove that class of
  error.
- **Replace a relationship with separate statements outside a
  transaction.** A failure part-way would leave both relationships or
  neither.
- **Keep an application-level identity that survives replacement.** It
  would hide a real change of identity from the user and from other
  clients, and is the start of the history framework the project excludes.
- **A dedicated server-side editing API.** RelateViz adds no database API
  of its own; the standard interfaces are sufficient.

## Consequences

Editing needs nothing from the server beyond the standard interfaces, and
uses the same statements for embedded and direct connections on both transports.

Anything holding the old element ID of a replaced relationship, such as a
selection or an open inspector, must be moved to the new one. Another
client that held the old ID sees a deleted relationship.

Direct HTTP connections from another origin depend on the upstream fix
described in [ADR-0009](0009-dual-transport.md) to roll back an explicit
transaction.

Mutation tests run only against disposable databases.

## Verification

Phase 0 M01–M12 passed. In V3, on both transports and against disposable
stores:

1. Create, update and delete nodes and relationships by element ID; other
   properties are preserved and the server's counters match.
2. A label, type and property key containing spaces and a backtick
   round-trip unchanged.
3. Replacing a relationship keeps its properties, returns a new ID and
   removes the old one; a replacement that fails part-way leaves the
   original intact.
4. A multi-statement edit is invisible outside the transaction until
   commit, and absent after rollback.
5. A write to a read-only store and a duplicate key are both refused and
   reported with the server's message, leaving no partial change.
