---
type: adr
area: web
claim: 6883c9d1e91edde0c0b6ff8383c6f47fe7e1d4d7
date: 2026-12-07
name: 0023-interim-graph-renderer
status: accepted
status_note: >-
  Accepted as an interim decision, agreed with the maintainers, December
  2026. A follow-on ADR for RelateViz's own renderer will supersede it.
tags:
  - frontend
  - rendering
  - dependency
title: Render the V2 graph with force-graph behind a replaceable adapter, as an interim choice
REFERENCES:
  - "[[adr/0005-browser-application-toolchain]]"
  - "[[adr/0011-graph-identity]]"
---

# ADR-0023 — Render the V2 graph with force-graph behind a replaceable adapter, as an interim choice

## Context

V2 needs an interactive graph view: a continuously running force layout
that absorbs added and removed elements without restarting, custom node
drawing, parallel and opposing relationships and self-loops that stay
distinguishable and selectable, and pan, zoom, select, drag and pin. The
same view has to serve data, observed schema and graph-type graphs
(`docs/WISHLIST.md`, V2 interactive graph visualiser;
[issue #5](https://github.com/zafnz/relateviz/issues/5)).

The maintainers have decided that RelateViz will eventually have a renderer
of its own, covered by a later ADR, and that V2 uses an off-the-shelf
library until then (December 2026). The choice here therefore only has to
carry V2, and should be cheap to remove.

A spike compared force-graph, vis-network, Cytoscape.js (canvas and its
experimental WebGL mode) and sigma.js 4, each behind the same adapter, on a
topology fixture and on graphs of up to 2,000 nodes and 5,000
relationships ([issue #49](https://github.com/zafnz/relateviz/issues/49),
[findings](../../investigations/49-renderer-spike/README.md)). All but
Cytoscape's WebGL mode met the functional checks. They differed in custom
drawing, in how much adapter code they needed, and in speed: force-graph
held 50 fps or more at every size in software rendering, while the others
fell to between 5 and 20 fps from 500 or 2,000 nodes.

## Decision

V2 renders graphs with force-graph: d3-force layout drawn on a 2D canvas.
The proposed V2 size target is smooth interaction up to 500 nodes and 1,000
relationships, and usable up to 2,000 and 5,000.

The renderer sits behind a small adapter in `web/src/ui/`. The adapter takes
the graph model's nodes and relationships, raises selection and pin events,
and exposes view controls. No other module imports force-graph, and the
graph model in `web/src/core/` knows nothing about it.

Node drawing, relationship labels, curvature for parallel and opposing
relationships, and self-loop placement are drawn by RelateViz code through
force-graph's canvas callbacks. These are kept as plain functions so that
RelateViz's own renderer can reuse them.

This decision is interim. A follow-on ADR will decide RelateViz's own
renderer and supersede this one.

## Alternatives considered

- **Cytoscape.js.** Draws parallel relationships, loops and labels best
  with no custom code. Rejected: it has no drawing hook for nodes (only
  style properties or images), none of its layouts runs continuously, so
  the adapter had to drive d3-force itself and layout fell to 5 fps at
  2,000 nodes, and its WebGL mode did not draw labels or images.
- **sigma.js 4.** The most built in, on WebGL. Rejected: custom drawing
  means GLSL, the incremental layout and pinning relied on library
  internals, and its speed could not be shown in the spike.
- **vis-network.** Complete, with loops and labels built in. Rejected:
  slowest from 500 nodes and the largest bundle.
- **Write RelateViz's own renderer now.** Rejected for V2 by the
  maintainers; it is the planned successor.

## Consequences

The view starts with one small MIT-licensed dependency (with d3 modules
under ISC and BSD-3-Clause) and the speed margin the size target needs.

RelateViz owns more drawing code than with Cytoscape.js or sigma.js:
relationship labels, curvature and loop placement. In the spike, loops
pointed in a fixed direction and could lie across a neighbouring
relationship; placing them in free space is adapter work.

Replacing the renderer later touches only the adapter. Any feature that
reaches past the adapter to force-graph directly makes that replacement
harder.

## Verification

1. A query returning the spike's topology fixture shows every node,
   parallel and opposing relationship and self-loop, each selectable.
2. A dragged node stays pinned while the layout continues; expansion adds
   nodes without rearranging those already shown.
3. 500 nodes and 1,000 relationships pan and zoom smoothly on a typical
   laptop.
4. Only the adapter module imports force-graph.
