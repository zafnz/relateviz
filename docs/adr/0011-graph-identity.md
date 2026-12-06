---
type: adr
area: web
date: 2026-12-05
name: 0011-graph-identity
status: accepted
tags:
  - identity
  - graph
title: Identify graph entities by element ID within a session
---

# ADR-0011 — Identify graph entities by element ID within a session

## Context

The application has to recognise the same node or relationship when it
appears in several results, find the endpoints of a relationship, and
address an entity when editing it. It must also keep the virtual nodes and
relationships that schema procedures return apart from stored data.

Phase 0 found that both transports return the same element ID strings, that
`elementId()` lookups return the same entities, and that the legacy numeric
`id()` is not unique across nodes and relationships. Element IDs survived
closing and reopening a store, and a deleted node's ID was not reused.
Relate documents that numeric IDs are never reused (Relate
[ADR-0165](https://github.com/relatedb/relate/blob/main/docs/adr/0165-info-command.md)), and a delete followed by a reopen
confirmed it ([issue #16](https://github.com/zafnz/relateviz/issues/16)).
The element ID text is not stable across releases: its form changed before
v1.5.0 and the old form stopped resolving
([ADR-0554](https://github.com/relatedb/relate/blob/main/docs/adr/0554-dash-bearing-element-id-segment.md)), and a proposed
change, not in the tested revision, would change it again and calls
element IDs opaque to clients
([ADR-0698](https://github.com/relatedb/relate/blob/main/docs/adr/0698-sortable-element-id.md)). Virtual
entities use IDs in the same format that match no stored entity (G01, G02,
G04 in [RESULTS.md](../../investigations/phase0/RESULTS.md)).

Element IDs exist on Bolt only from protocol version 5.0. Relate also
speaks Bolt 4.4, where the driver substitutes the numeric ID for the element
ID: the first node and the first relationship of a store both get `"0"`, and
a lookup by that value finds nothing
([issue #14](https://github.com/zafnz/relateviz/issues/14)).
[ADR-0009](0009-dual-transport.md) therefore requires Bolt 5.

## Decision

The identity of a node or relationship is its element ID string, as
returned by the server, on both transports. The application treats it as
opaque: it does not parse it or derive meaning from its format.

Nodes and relationships have separate identity spaces. An entity is known
by its kind together with its element ID, and lookups by ID are separate
queries for nodes and for relationships.

Identity is scoped to one database and one session. Element IDs are not
written to sidecar files, ontology metadata or any other storage that
outlives the session, and no feature assumes that an ID seen earlier still
names the same entity after a delete.

Graph extraction is a generic walk over result values. It collects nodes,
relationships and paths wherever they appear, including inside lists and
maps, and merges them by element ID. When a relationship's endpoints are
not in the result, they are fetched by ID; the application never invents a
placeholder node. Paths are normalised to their nodes and relationships
with start and end IDs.

An entity is virtual if the query that produced it is a schema query. The
application records this when it runs the query, and virtual entities are
never offered for data editing or looked up by ID. Their IDs are unique
only within one result: Relate gives virtual entities negative numeric IDs
and each schema query numbers its own from −1, so the same element ID names
different virtual entities in different results. Virtual entities are
therefore never merged by ID with stored entities or with virtual entities
from another result. They cannot be edited either: Relate accepts property
`SET` and `REMOVE` and `DELETE` on them and silently does nothing, so an
edit would appear to succeed
([issue #16](https://github.com/zafnz/relateviz/issues/16)).

## Alternatives

- **The numeric `id()`.** Deprecated upstream, and the same number names
  both a node and a relationship.
- **Identity from a key property.** Arbitrary databases have no agreed key,
  and relationships usually have none.
- **Detect virtual entities from the ID format.** Relate documents negative
  numeric IDs for virtual entities, but the element ID text is opaque, and
  the proposed element ID change would give a negative ID no element ID at
  all ([ADR-0698](https://github.com/relatedb/relate/blob/main/docs/adr/0698-sortable-element-id.md)). The producing query
  is a signal that does not depend on either.
- **Persist element IDs to restore a view later.** Works in testing, but
  rests on behaviour that is not guaranteed.

## Consequences

One identity scheme serves rendering, expansion and editing on both
transports. Saved layouts or bookmarks that refer to specific entities
cannot rely on element IDs and would need another design.

An entity deleted by another client simply fails to resolve. Features must
treat a failed lookup as "no longer exists", not as an error in the
application.

A future undo feature cannot restore an entity under its old identity; a
recreated entity is a new one. See also
[ADR-0012](0012-graph-mutation.md).

## Verification

Phase 0 G01, G02 and G04 passed. In V2, on both transports:

1. The fixture queries yield the expected distinct nodes and relationships,
   including parallel relationships, a self-loop and entities nested in
   lists and maps.
2. A relationship-only result resolves its endpoints with one lookup and
   creates no placeholder.
3. Each returned entity is found again by its element ID, and a
   relationship's start and end IDs match the returned nodes.
4. Entities from the schema visualisation and graph type queries are marked
   virtual and expose no editing actions.
5. A Bolt connection limited to protocol 4.4 is refused before any result
   reaches graph extraction, so no numeric ID is ever used as an element ID.
