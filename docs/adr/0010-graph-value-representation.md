---
type: adr
area: web
date: 2026-12-05
name: 0010-graph-value-representation
status: accepted
tags:
  - values
  - transport
title: Represent Cypher values with one typed form on both transports
---

# ADR-0010 — Represent Cypher values with one typed form on both transports

## Context

The two transports deliver values differently. The HTTP Query API sends
typed JSON, with Integer and Float values as decimal text; the Bolt driver
returns its own classes. JavaScript numbers cannot hold every Cypher
integer, and Cypher distinguishes Integer from Float where JavaScript does
not. Cypher Integers are 64-bit, and Floats include `NaN`, `Infinity`,
`-Infinity` and `-0.0`, which plain JSON cannot carry. Phase 0 found
further differences on the way to a matching comparison: the two transports
format fractional seconds differently, and the Query API stored typed
temporal and duration parameters as text (T03, G03 in
[RESULTS.md](../../investigations/phase0/RESULTS.md)).

That last difference was the documented behaviour of the tested release,
Relate v1.5.0. Relate has since made typed Query API parameters bind the
type their tag names, and requires their numbers as text
([Relate ADR-0743](https://github.com/relatedb/relate/blob/main/docs/adr/0743-one-typed-value-decoder.md)).
RelateViz targets the next release, which is expected shortly, and does
not keep support for v1.5.0.

Relate also has UUID and vector values. The Query API sends them as typed
values, but Relate's Bolt server sends both as plain strings, because the
Bolt versions it speaks have no structure for them. A UUID arrives as its
canonical text, and a vector as the text of its Cypher constructor, for
example `vector([0.1, 0.2], 2, FLOAT)`. Byte arrays are the reverse: one
enters a statement only as a Bolt parameter and cannot be stored, and the
Query API refuses them as parameters, so an HTTP result never holds one.

The Bolt driver does not check the range of a `BigInt` parameter. It sends
2^63 as -2^63 and 2^64 as 0 without an error
([issue #15](https://github.com/zafnz/relateviz/issues/15)).

## Decision

The transport adapters ([ADR-0009](0009-dual-transport.md)) convert every
value to and from one shared representation:

| Cypher type | Shared representation |
| --- | --- |
| Integer | `BigInt`, always |
| Float | `Number`, including `NaN`, `Infinity`, `-Infinity` and `-0` |
| String, Boolean, null | the JavaScript equivalents |
| List, Map | array and plain object of shared values |
| Date, Time, LocalTime, DateTime, LocalDateTime | a typed value holding canonical text, with trailing zeros of fractional seconds removed |
| Duration | a typed value holding months, days, seconds and nanoseconds |
| Point | a typed value holding SRID and coordinates |
| Byte array | a typed value holding Base64 text (Bolt only) |
| UUID | a typed value holding canonical text |
| Vector | a typed value holding the coordinate type and the coordinates, as `BigInt` or `Number` by that type |
| Node, Relationship, Path | see [ADR-0011](0011-graph-identity.md) |

The same rule applies to parameters: a `BigInt` is sent as Integer and a
`Number` as Float, on both transports. Shared code rejects a `BigInt`
outside the signed 64-bit range before anything is sent, so both transports
fail the same way.

The HTTP adapter sends parameters as typed values under a typed Query API
content type, with Integer and Float values as text. Float text spells the
special values `NaN`, `Infinity` and `-Infinity` and keeps the sign of
`-0`.

Values written to the database go through one shared helper that turns a
shared value into a typed parameter. Temporal, duration and point values
are sent as typed parameters and are stored with their type on both
transports.

Byte arrays, UUIDs and vectors are read-only in the application. A map is
never offered as a property value, because Relate cannot store one as a
property.

## Alternatives

- **JavaScript numbers for integers that fit.** Integers above 2^53 would
  be corrupted silently, and a round trip could turn an Integer property
  into a Float.
- **Use the Bolt driver's value classes as the shared form.** The HTTP
  adapter, and static deployments that use HTTP only, would depend on the
  driver.
- **Native JavaScript `Date` for temporal values.** It has millisecond
  precision and no notion of a date without a time, a local time or a named
  zone.
- **Send temporal values as text and construct them in Cypher**, for
  example `date($p)`. Phase 0 used this to work around v1.5.0. With typed
  parameters bound by type on both transports it is an extra code path in
  every write for no benefit.
- **Edit UUIDs and vectors.** Over Bolt they are indistinguishable from
  strings, so the same edit would store a different type depending on the
  transport.

## Consequences

Integer and Float stay distinct and exact through display, editing and
write-back. Code that does arithmetic or JSON serialisation on result
values must handle `BigInt` and the non-finite floats explicitly; plain
`JSON.stringify` rejects the first and writes `null` for the second.

Editors for temporal, duration and point values work on the typed form and
its text, not on JavaScript dates. The application does not interpret time
zones itself.

All property writes share one code path, so a new value type is added in
one place plus the two adapters.

In V2 the result views and inspector show a UUID received over HTTP as
its canonical text marked as a UUID, and a vector as its coordinate type,
dimension and coordinates. Over Bolt both arrive as strings and are shown
as strings. The application does not infer a type from the text, because a
stored string can look exactly like a UUID or a vector constructor.
Editing them is V3 work: over Bolt such a property is edited as a string,
and editing it replaces it with a string; over HTTP they are recognised and
read-only.

RelateViz needs a Relate release that includes Relate ADR-0743. Pinning
v1.5.0 would store temporal, duration and point parameters as text over
HTTP. ADR-0743 reached Relate `main` on 1 December 2026, after v1.5.0 was
tagged. Relate tags its releases from `main`, so the next release is
expected to include it; confirm that in the release before pinning it.

## Verification

Phase 0 T03 and G03 passed on v1.5.0, apart from typed temporal
parameters over HTTP. All five items below passed on both transports, both
directly against `relate serve` and through an embedded host, on Relate
`main` at `682272563ce1a125d546cf79f102530ffff7ea70` (version 1.5.1, not yet
tagged), with Bolt 5.4 and the pinned driver
([issue #15](https://github.com/zafnz/relateviz/issues/15),
`investigations/15-value-representation/`). In V2, keep these in the
transport comparison check, on both transports, against the pinned Relate
release:

1. `9007199254740993` is returned exactly, and round-trips as a parameter
   and as a stored property. `2^63` as a `BigInt` is rejected before it is
   sent, with the same error on both transports.
2. `1` sent as `BigInt` is stored as Integer and `1` sent as `Number` as
   Float.
3. `NaN`, `Infinity`, `-Infinity` and `-0` round-trip as parameters and as
   stored properties.
4. Every temporal type, a sub-second duration, and 2D and 3D points read
   back identically from both transports, and values written as typed
   parameters read back with their type, not as strings.
5. A UUID and a vector in a result are displayed on both transports, and a
   byte array over Bolt. From V3, over HTTP they cannot be edited, and a
   map offered as a property value is rejected before it is sent.
