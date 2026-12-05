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
typed JSON; the Bolt driver returns its own classes. JavaScript numbers
cannot hold every Cypher integer, and Cypher distinguishes Integer from
Float where JavaScript does not. Phase 0 found further differences on the
way to a matching comparison: the two transports format fractional seconds
differently, and the Query API stores typed temporal and duration
parameters as text, as documented (T03, G03 in
[RESULTS.md](../../phase0/RESULTS.md)).

## Decision

The transport adapters ([ADR-0009](0009-dual-transport.md)) convert every
value to and from one shared representation:

| Cypher type | Shared representation |
| --- | --- |
| Integer | `BigInt`, always |
| Float | `Number` |
| String, Boolean, null | the JavaScript equivalents |
| List, Map | array and plain object of shared values |
| Date, Time, LocalTime, DateTime, LocalDateTime | a typed value holding canonical text, with trailing zeros of fractional seconds removed |
| Duration | a typed value holding months, days, seconds and nanoseconds |
| Point | a typed value holding SRID and coordinates |
| Byte array | a typed value holding Base64 text |
| Node, Relationship, Path | see [ADR-0011](0011-graph-identity.md) |

The same rule applies to parameters: a `BigInt` is sent as Integer and a
`Number` as Float, on both transports.

Values written to the database go through one shared helper that builds the
Cypher expression for a value. Temporal and duration values are sent as
text and constructed in Cypher, for example `date($p)`, so they are stored
with their type on both transports.

Byte arrays are read-only in the application, and a map is never offered as
a property value, because Relate cannot store either as a property.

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
- **Send typed temporal parameters and accept the difference.** The same
  edit would store a temporal value over Bolt and a string over HTTP.

## Consequences

Integer and Float stay distinct and exact through display, editing and
write-back. Code that does arithmetic or JSON serialisation on result
values must handle `BigInt` explicitly; plain `JSON.stringify` does not.

Editors for temporal, duration and point values work on the typed form and
its text, not on JavaScript dates. The application does not interpret time
zones itself.

All property writes share one code path, so a new value type is added in
one place plus the two adapters.

## Verification

Phase 0 T03 and G03 passed. In V2, keep these in the transport comparison
check, on both transports:

1. `9007199254740993` is returned exactly, and round-trips as a parameter
   and as a stored property.
2. `1` sent as `BigInt` is stored as Integer and `1` sent as `Number` as
   Float.
3. Every temporal type, a sub-second duration, and 2D and 3D points read
   back identically from both transports, and written values read back
   with their type, not as strings.
4. A byte array in a result is displayed and cannot be edited; a map
   offered as a property value is rejected before it is sent.
