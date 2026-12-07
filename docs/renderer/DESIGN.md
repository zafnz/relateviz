# RelateViz — Graph renderer and visual exploration design

**Status:** proposed design brief for maintainer review; not an accepted ADR or an implementation ticket.  
**Scope:** the production graph canvas, exploration interactions and V4 visualisation designer; longer-term directions are deliberately included.  
**Date:** December 2026.

Read [PROJECT.md](../PROJECT.md), [WISHLIST.md](../WISHLIST.md) and [AGENTS.md](../../AGENTS.md) first. This document elaborates the user experience and capabilities; it does not change release scope or supersede accepted ADRs. Where a proposal differs from an existing decision, raise it with the maintainers. Figures are illustrative, not pixel-perfect UI specifications. Fictional domain examples are for demonstration only; the product must not depend on them.

## 1. Product intent

RelateViz should feel like an instrument for exploring a graph, not a query result that happens to be drawn as circles and lines. The user should be able to start with a small set of entities, explore their surroundings, understand patterns, organise what they discover and return to an intelligible view. A beautiful static diagram is less important than a canvas that remains usable throughout an investigation.

The renderer must be ontology-agnostic. Nothing guarantees a `name` property, a particular label, a tree, a directed acyclic graph, a community structure, a useful numeric metric or even a stored ontology. A graph may consist of isolated nodes, one enormous hub, dense random connectivity, repeated patterns, multiple disconnected components, cycles, self-loops, parallel or opposing relationships and entities with multiple or no labels. It may mix several of those shapes in the same result. Properties can be missing, heterogeneous or large. Labels, property names and values can contain arbitrary Unicode and punctuation.

A result with 1,000 nodes and roughly 1,000 outgoing relationships per node (about one million directed relationship records, depending on loops and multiplicity) is a useful example of the eventual operating envelope, **not a V2 acceptance requirement**. No assumption should be made that edge counts are proportional to node counts or that every edge can be drawn legibly. Supporting dense graphs can mean aggregation, filtering, sampling with disclosure, density views or alternative representations rather than one million simultaneously distinguishable strokes. Do not tackle the hardest graph first.

### Experience principles

- **Spatial stability:** preserve the user's mental map; incremental exploration should not reset the layout or camera.
- **Progressive disclosure:** show enough to understand the current task; reveal detail on demand.
- **User control:** manual positions, pins, selections, filters and layout choices have meaning and are reversible where possible.
- **Truthful representation:** distinguish stored entities, virtual schema entities, visual groups, incomplete results and inferred patterns. A visual simplification must not invent a database relationship.
- **Graceful degradation:** remain responsive as graph size, density and visual complexity increase; disclose limits rather than silently dropping information.
- **Domain neutrality:** topology and metadata may inform presentation, but the renderer must work without either a domain model or presentation configuration.
- **Separation of concerns:** visual operations are not graph mutations. The V4 designer and future analytics should not require replacing the V2 canvas.

## 2. Conceptual architecture

The following is a proposed responsibility model, not a commitment to five packages, five copies of the graph or a particular rendering library.

```mermaid
flowchart TD
    A[Relate database / query results] --> B[Normalised exploration graph]
    B --> C[Visual projection]
    S[Style resolver] --> C
    O[Observed schema / stored ontology / enforced graph type] --> S
    P[Active presentation profile] --> S
    C --> D[Layout and geometry]
    C --> E[Renderer and picking]
    D --> E
    U[Interaction controller / commands] --> B
    U --> C
    U --> D
    U --> E
    E --> U
    W[Workspace and session state] <--> U
```

| Responsibility | Owns | Must not own |
| --- | --- | --- |
| Graph adapter and normalisation | Typed graph values, opaque entity identities, endpoints, query and source provenance | Drawing, coordinates, styling decisions |
| Exploration graph | Loaded entities, adjacency, expansion memberships, fetch state, selections of actual entities | GPU resources; schema writes |
| Visual projection | Visible entities, virtual groups, aggregated edges, filtering, provenance mappings, style and LOD | Invented stored entities; mutation authority |
| Style resolver | Resolved geometry, paint, captions, visibility and conditional styles | Persistence destinations; arbitrary code execution |
| Layout | Positions, velocities, constraints, collision geometry, local/global layout requests | Database fetching or React components |
| Renderer | Camera, drawing, hit-testing, selection overlays, animation and screen-space detail | Query execution, persistence or domain-specific assumptions |
| Interaction/controller | User intent, command routing, operation lifecycle, undo and navigation | Implicit database mutations |
| Presentation persistence | Source selection, validated profiles, explicit saves and import/export | Renderer implementation details; session-only entity IDs |

Respect [ADR-0018](../adr/0018-repository-layout.md): framework-independent product logic belongs under `web/src/core/`; React UI belongs under `web/src/ui/`. Exact module boundaries and technology selection are subjects for investigation and proposed ADRs. The conceptual layers may share indices and buffers to avoid unnecessary duplication.

### 2.1 Identity and provenance

Follow [ADR-0010](../adr/0010-graph-value-representation.md), [ADR-0011](../adr/0011-graph-identity.md) and [ADR-0015](../adr/0015-schema-sources.md). Database entities are identified by kind and opaque element ID within a database/session. Virtual schema entities are scoped to their producing result and cannot be edited or looked up as stored data. Endpoint resolution is performed by the graph adapter, not by inventing a placeholder database node.

A visual item can represent one entity, many entities or a non-entity (annotation, region, density tile, expansion affordance). Maintain an explicit mapping from visual items to their underlying entities or query/projection descriptors; a group edge is not a stored relationship. Deduplicate real entities across repeated results and paths. Never merge distinct parallel edges merely because their endpoints and types match.

Use a shared renderer for real data graphs, observed-schema graphs, declared graph types and stored ontology visualisations where practical. Their semantic source, editing permissions and identities remain separate.

## 3. Force-directed layout and spatial stability

![Incremental layout and anchoring](figures/incremental-layout.svg)

The default experience is an interactive, continuously simulated force-directed graph that settles when idle. The first implementation should prioritise predictable interaction on ordinary graphs.

### Core behaviours (V2 design)

- Initial layout should give each component reasonable space, avoid overlapping nodes and not require the user to immediately untangle the result.
- Pan and zoom independently of simulation; fit all and fit selection are explicit actions. Do not continually refit while the user explores.
- Drag a node directly, with immediate visual feedback. Other nodes can move to accommodate it. Pin/unpin a node explicitly; pinned positions do not move under layout. A pin is not a database property.
- Incremental insertion seeds new neighbours around an existing anchor or relevant neighbourhood. Retain old coordinates and avoid restarting the entire layout. Batch large insertions and animate changes where useful.
- On removal, reclaim local space without a global reshuffle. Separate disconnected components and prevent their bounding regions from unnecessarily overlapping.
- Collision geometry reflects actual shape dimensions and configured padding, including rich or rectangular nodes; label avoidance may be a separate screen-space pass.
- Freeze/resume simulation without disabling interaction. Offer a deliberate re-layout action; never interpret a minor style change as a request to completely re-layout the graph.
- Show a selected node's immediate relationships and retain a stable hover/selection state while coordinates update.

### Further refinement (proposed, release assignment subject to approval)

Three positioning modes: **free**, **anchored** (soft preference for the user's last position), **pinned** (hard constraint). Dragging an unpinned node may anchor it on release; exact default and modifiers should be usability-tested. Dragging a pinned node deliberately updates its pinned position. Pins win over automatic layout, including tidy commands unless the user explicitly releases them. Anchored nodes may yield if required by collisions or manual changes elsewhere.

Provide multi-select (click modifiers, box and lasso), group drag, pin selection, tidy selection and tidy everything. Local simulation should preferentially disturb an affected neighbourhood rather than unrelated regions; settle or stop work when changes are insignificant. Offer layout undo/redo or position snapshots. If a pinned layout creates unsatisfiable constraints, disclose overlap instead of silently moving pins.

Potential controls: node repulsion, edge length, attraction, collision padding, gravity, component spacing and layout strength. Expose friendly presets before a panel of physics constants. Avoid applying full attraction for every parallel edge; use bounded or normalised weights where appropriate. Document that geometric proximity is not proof of semantic similarity.

## 4. Exploration and controlled expansion

![Expansion menu and focus preview](figures/expansion.svg)

The renderer is driven by exploration commands, not arbitrary embedded queries. A transport-independent service handles fetching, cancellation, paging, errors and capability differences. The graph must distinguish loaded degree from database degree; an unknown count is not zero.

V2 baseline: expand a selected node, add the returned adjacent nodes and relationships without duplicating existing entities, inspect their properties, filter relationship types, remove/collapse a previously expanded region and handle partial results or errors clearly. Keep original query roots if the user collapses an expansion. The exact V2 limits and interaction design should be agreed in its implementation tickets.

Future expansion controls:

| Operation | Intended behaviour |
| --- | --- |
| By relationship type/direction | Incoming, outgoing or both; choose one or more types |
| By destination | Filter by labels or property predicates; support unlabelled and multi-label nodes |
| Paginated expansion | Fetch the next bounded page; stable cursor/order where supported; otherwise disclose limitations |
| Preview | Show known/estimated counts and whether the operation may exceed its budget; avoid an unbounded count query |
| Expand to depth N | Explicit node, edge, time and request budgets; interruptible traversal |
| Shared neighbours | Explore common connections of selected nodes, with clear any/all semantics |
| Connect visible nodes (X-ray) | Retrieve previously unloaded real relationships among visible entities without adding other nodes |
| Find path | Fetch and reveal a bounded path between selected entities; preserve context |
| Branch collapse | Remove the visual contribution of one expansion without removing entities retained by another source |

Track provenance/membership by root query, expansion operation, path result and explicit user retention. Collapsing A must not remove a node still retained by B. Filtering hides rather than unloads; unloading releases data when no longer retained. Neither deletes stored data. Allow a deliberate reset of the exploration.

Supernodes and dense neighbourhoods must have safe bounds even before advanced visualisation exists: default to a bounded expansion, indicate truncation, permit cancellation and avoid automatic recursive expansion. Counts and paging must respect transport capabilities; stale or late responses must not repopulate a closed graph or a changed session. Partial success remains inspectable, with retries that merge by identity.

## 5. Semantic zoom, labels and detail

![Semantic zoom](figures/semantic-zoom.svg)

Zoom should change the information presented, not simply scale every object. Start with sensible label suppression and prioritisation; introduce richer levels progressively. A possible long-term progression:

| View | Nodes | Edges | Text |
| --- | --- | --- | --- |
| Overview | Communities, clusters or density cells where available | Major inter-group connections, density or none | Group captions, counts, selected landmarks |
| Far | Small glyphs and prominent hubs | Thin, subdued, optionally aggregated | Selected and important nodes |
| Exploration | Distinct shapes, colours and sizes | Relevant directions, curves and self-loops | Non-overlapping node captions; selected edge labels |
| Detail | Full glyph and icon treatments | Individual edges, arrows, richer styles | Relationship captions and extra node information |
| Inspection | Optional rich node cards and property rows | Precise endpoints and selection handles | Formatted properties and metadata |

Use screen-space thresholds, hysteresis and animation to avoid flicker between levels. Label selection should prefer active selection, keyboard focus, hover, search hits, pinned landmarks and then configured priorities; collision avoidance should not depend on input ordering. Keep essential text readable and accessible in the property inspector even when a label is suppressed. Offer controls for always/on focus/automatic/never and a readable minimum font size. Label visibility, node visibility and membership are different concepts.

Semantic zoom must not silently remove stored data from the exploration graph. A zoomed-out aggregate needs a clear affordance to drill into its contents and understand what was condensed. Preserve stable group membership during zoom where practical.

## 6. Grouping, collapsing and alternative representations

![Groups and collapsed aggregates](figures/grouping.svg)

Support visual group objects independently of real database nodes. Future grouping sources include manual selection, label combinations, property values, expansion provenance, topology-based communities and structural equivalence. Groups can have a user-supplied title, colour, boundary, summary and nested children. Decide how overlapping groups are represented; a single collapsed projection should use a defined membership policy so counts and edges are not duplicated silently.

An expanded group can show its boundary and contents; a collapsed group can show node/edge counts, type distribution, important members and external connections. Aggregate edges record exact underlying relationships where loaded, including direction, types and multiplicity. Internal edges count separately. Distinguish computed totals from estimates or sampled data. Restore member positions when expanding, with local adjustments as required. Move a collapsed group and carry the member-relative geometry with it.

Automatic community detection is optional and does not guarantee meaningful communities in arbitrary data. For a nearly complete graph, a matrix (adjacency or block-density view), type-to-type counts or a focus-only edge view may communicate more than force-directed layout. A matrix should support ordering, selecting cells/blocks, drill-down and linked selection with the canvas. This is later work, not a V2 dependency.

Other later possibilities: structural compression of repeated motifs, near-identical-neighbour grouping and virtual graph territories. Preserve reversibility and provenance; never disguise a hypothetical connection as actual data.

## 7. Relationships and dense graphs

![Edge rendering and dense-graph alternatives](figures/edges-and-density.svg)

Relationships are first-class interactive objects. V2 must represent direction, isolated nodes, self-loops and multiple edges between the same endpoints, including opposing directions. Curved routing and parallel-edge fan-out are required V2 capabilities, not merely optional styling refinements. Distinct relationships should remain distinguishable at usable scales. Edge labels and arrowheads should have stable positioning, avoid clipping into nodes and permit hit-testing with a sensible screen-space tolerance. An edge must be selectable even if overlapping edges require a disambiguation affordance.

### Curved edges and multigraph routing (V2)

![Reference example of curved parallel and opposing edges, straight single edges, and multiple self-loops](figures/curved-edge-reference.svg)

*Vector reconstruction of the maintainer-supplied visual reference. The routing behaviour is the requirement; the colours, typography and particular arrangement are illustrative, not a prescribed theme.*

- Use straight edges for a single connection between distinct nodes by default, and fan out multiple connections into distinct curved paths. This includes multiple relationships with identical types and endpoints and relationships in opposite directions. Do not merge them by default.
- Assign stable curvature lanes using the unordered endpoint pair and individual relationship identity, accounting for direction when constructing the path. Avoid unnecessary lane reshuffling as nodes move, results are reordered, or neighbours expand; handle newly added and removed relationships without restarting layout. Reciprocal relationships must not accidentally overlap because their endpoint order is reversed.
- Render self-loops as visible curved paths outside the node boundary, with distinct angles, radii or offsets for multiple loops on one node. Preserve each loop's identity, type, arrowhead and selection target.
- Attach paths to the actual rendered node boundary (including non-circular shapes as they become available). Place direction markers at the target end, oriented along the curve tangent, with sufficient clearance from node glyphs and selection outlines. Recompute geometry continuously during dragging and layout animation.
- Place captions along or near their own paths, with readable orientation and separation from neighbouring captions and nodes. Use a readable horizontal default or an upright tangent-aligned style; support configurable placement and typography in V4. Suppress low-priority captions when necessary at small scales, not the underlying relationships.
- Hit-test the actual curved path in screen space, including self-loops; selecting, hovering or highlighting one relationship must not select all others between its endpoints. Where curves overlap at small scales, offer deterministic disambiguation and preserve access to each relationship's properties.
- Keep curve geometry distinct from force simulation and relationship identity. The choice of quadratic/cubic Bézier curves, arcs or an equivalent technique is an implementation decision to investigate; orthogonal routes and elaborate obstacle avoidance are not V2 requirements. V4 can expose routing preferences via the same presentation rules used for colours, captions and line styles.

Potential refinements:

- Independent node/edge opacity, width and visibility; foreground selected paths and background unrelated edges.
- Additional routing modes such as orthogonal routes, configurable curvature and obstacle avoidance. Selected direction animation is optional and respects reduced motion.
- Edge captions positioned along or near the path, with collision checks and readable orientation; inspect original values without relying on the drawn label.
- Aggregate exact parallel edges by endpoint/type/direction when useful; show counts and allow drill-down. A selected member can be individually exposed.
- Bundle spatially similar edges to reduce clutter. Bundles are visual routes, not network junctions: do not imply that any source connects to any destination. Hover or selection exposes actual constituent relationships.
- Density-aware modes: only incident edges, only selected types, thresholded or sampled background edges with explicit counts, aggregation by groups, or matrix view.
- When an edge is hidden, report this in the legend/inspector. Separate database totals (when known), loaded totals, visible logical totals and rendered primitives.

### Dense graph design horizon

A force simulation with a spring for every edge can become expensive even if repulsion is approximated. One million edges may also exhaust parsing, memory, picking or transfer budgets before drawing begins. Later investigations should compare bounded edge attraction, weighted pair summaries, multilevel layouts, spatial indices, edge streaming, GPU buffers, adaptive drawing budgets, adjacency views and explicit density modes. Preserve accurate underlying adjacency and drill-down where data is loaded; communicate sampling and any unloaded data. Avoid all-pairs work on the main UI thread for unbounded inputs.

V2 need not load or render a million edges. It must avoid baking in assumptions such as one DOM element per edge forever, one-to-one visual identity, synchronous full re-layout on every change, or a hard-coded ratio of edges to nodes. Implement only the smallest useful abstractions justified by the current work.

## 8. Alternative and mixed layouts

![Alternative graph layouts](figures/layouts.svg)

Force-directed is the default; future layout algorithms offer task-specific organisation.

| Layout | Use |
| --- | --- |
| Hierarchical / layered | Directed dependencies and ancestry; handle cycles by condensation or explicit back edges |
| Radial | Distance from a chosen root, with directed or undirected hop semantics |
| Circular | Peer relationships and selected cycles |
| Columns / swimlanes | Labels, types, property values or user-defined groups |
| Timeline | Explicitly chosen temporal properties; missing/invalid timestamps get a separate treatment |
| Component packing / grid | Disconnected components, isolated nodes and repeated shapes |
| Community / clustered | Exploit actual connectivity where useful |
| Manual / fixed | A curated diagram whose positions are controlled by the user |

Later, apply layouts to a selection or visual group, rather than the whole graph. Keep boundary edges and pinned positions; avoid destroying unrelated regions. Allow alignment, distribution, relative ordering and constraints such as keeping a selected property group together. A mixed-layout region needs a clear rule for membership, forces and future expansion.

Experimental graph magnets: place attractors on the canvas for explicitly configured predicates, e.g. one for `:Service` and another for `:Host`. Territories similarly attract matching nodes into user-drawn regions. Neither assumes these labels exist. Show what matched and allow the constraint to be removed.

## 9. Focus, navigation and analysis

![Focus lens and navigation](figures/focus-navigation.svg)

### 9.1 Focus lenses

Focus modes are visual projections; they should not change coordinates or implicitly change the explored graph. Support highlighting/fading before implementing complex lenses. Possible lenses: N-hop neighbourhood, incoming/outgoing, chosen relationship types, common neighbours, paths, property conditions, search results, movable spotlight and isolation. In isolation mode, retain a clear exit and restore the previous camera and view. Selection and focus should compose with style rules rather than permanently overwrite them.

### 9.2 Navigation

Pan, zoom, fit all/selection, click a node or edge to inspect, search and navigate to a result. Future features: minimap with draggable viewport, off-screen neighbour indicators, click-to-travel along an edge, smooth fly-to with reduced-motion option, browser-like back/forward navigation, named locations, breadcrumbs recording expansion provenance, split views, synchronised selection and an exploration heatmap. Support keyboard interaction and a list/table alternative when the canvas is not accessible or is too crowded.

### 9.3 Analytical commands (later)

| Command | Visualisation |
| --- | --- |
| Shortest path, bounded alternatives | Highlight routes; disclose direction/weight criteria and search bounds |
| Common neighbours | Highlight intersection or union as requested |
| Centrality / degree | Size or colour nodes according to a named metric and scope |
| Community detection | Colour/group computed communities; show algorithm and parameters |
| Bridges / articulation points | Highlight topology-sensitive connections or nodes; define directed/undirected interpretation |
| Cycles | Highlight bounded cycles rather than enumerate unbounded possibilities |
| Structural similarity | Show entities with similar neighbourhoods, using explicit criteria |
| Pattern search | Select a small motif and find matching structures; explicit labels/property constraints |
| Missing connections | Optional hypothesis based on a declared heuristic; never claim a relationship exists |
| Graph comparison | Mark added, removed and modified entities with a defined identity/matching policy |
| Spatial querying | Lasso real entities and use them as a starting set for an explicit database query |

Each command must state whether it operates on visible objects, the loaded graph or a database-wide query. Do not present subgraph degree or centrality as database-wide truth. Queries can be expensive or unsupported; bound work, surface cancellation/partial results and never silently substitute a different scope. Analysis results may feed style channels without modifying underlying graph data.

## 10. V4 — visualisation designer

![Style editor and node treatments](figures/node-styling.svg)

The renderer must be capable of custom appearances in V2 even though V4 supplies the interactive authoring and persistence experience. Use the same resolved style abstraction for built-in defaults, user profiles and later metrics. It is reasonable for V2 to have only a few built-in shapes and a simple default caption; do not implement the whole designer as part of V2.

### 10.1 Node style vocabulary

| Channel | Proposed configuration |
| --- | --- |
| Shape | Circle, rectangle, rounded rectangle, diamond, cylinder, polygon, icon-only or richer registered glyph |
| Fill and outline | Colour, opacity, border colour/width/style, optional state treatments |
| Size | Fixed dimensions or property/metric mapping with bounded ranges; width/height/aspect ratio and padding |
| Icon | Bundled icons or vetted offline assets; size, position, colour; optional icon plus text |
| Caption/title | Disabled, property, literal text or template, fallback chain, max lines and truncation |
| Label placement | Inside, above, below, left, right, overlay, automatic; alignment, offset, padding |
| Label typography | Font family from allowed/bundled choices, size, weight, italic, colour, background, outline/halo, wrapping and line height |
| Secondary text | Subtitle, property rows, badges, value formatting and visibility by detail level |
| Visibility | Automatic, always, focus-only, never; label priority independent of node membership |

Use actual geometry for collision, edge attachment and picking. Custom glyphs need a defined hit shape and attachment boundary. Never execute arbitrary scripts, HTML or remote asset URLs from a profile. Any future custom asset pipeline requires explicit safety, offline and portability design.

### 10.2 Edge style vocabulary

Configure colour, opacity, width, solid/dashed/dotted line style, curve/route preference, direction marker and arrow style, and optional property/metric-driven width or colour. Captions can display the relationship type, a property, a template, or nothing. Caption style includes position along the edge, offset, orientation, typography, background and visibility policy. Parallel edges and aggregates may use special treatments without losing access to the original edge properties.

### 10.3 Templates and property formatting

The following are proposed user-facing examples, not a final template grammar:

| Template | Example output (with illustrative properties) |
| --- | --- |
| `{name}` | Alice |
| `Name: {name}` | Name: Alice |
| `{name} ({role})` | Alice (Engineer) |
| `Version {version}` | Version 1.5.0 |
| `LIVES_IN ({tenure})` | LIVES_IN (Rented) |
| `{type}` | Depends on the final explicit metadata/property namespace; do not assume a `type` property |

Define how literal braces are escaped, how arbitrary property keys are addressed (including spaces/dots/braces), and how reserved metadata such as labels and relationship type is accessed without colliding with property names. Templates must be safe, deterministic and non-executable. Preserve null versus missing versus empty values, avoid `undefined`, and offer explicit missing-property fallback (alternative property, label/type, session display identifier, blank or a configured string). For partial templates, define whether a missing value blanks a field, removes an optional segment or triggers fallback for the entire template. Never assume `name` exists.

Use the typed value representation rather than coercing everything to a JavaScript number/string. Support formatting integers without precision loss, floats with precision and units, booleans, dates/times/durations, arrays and structured values with safe truncation. Localisation and formatting options should be explicit; the inspector exposes the unformatted value and type. Long text should wrap/truncate within defined bounds; control characters are handled safely. Text is rendered literally, not injected as markup.

### 10.4 Matching, composition and conditional rules

A profile can define global defaults, node rules and relationship rules. Match by label membership (including multi-label and unlabelled nodes), exact label set if desired, relationship type, endpoint conditions, property presence/value/type or computed metric. Conditions use a constrained predicate language, not `eval`. Rules may assign constant values, categorical palettes, thresholds or bounded continuous scales. Define missing values, out-of-range values and an explicit unknown category. Support conditional styling such as an unhealthy service being red or expensive links being wider, without implying those properties exist in arbitrary graphs.

Proposed resolution model for investigation: start with built-in defaults, optionally apply user-wide defaults, then the single active profile, resolve ordered rules per channel (later matching rules override earlier values), then apply temporary selection/focus overlays. Explicit overrides and ordering should be inspectable. Define exact precedence, multi-label conflicts, matching semantics and whether rule overrides merge individual fields in the V4 format ADR. Do not confuse rule composition within one profile with merging separate persistence sources, which ADR-0013 explicitly rejects.

```mermaid
flowchart LR
    A[Graph entity and optional metrics] --> D[Rule matching]
    B[Built-in and optional global defaults] --> D
    C[One active profile] --> D
    D --> E[Resolved style and caption]
    E --> F[Geometry and paint]
    G[Transient focus / selection / zoom] --> F
```

### 10.5 Designer interaction

Offer a style editor with a live preview, rule list, add/remove/reorder/duplicate controls and a way to inspect which rule supplied each visible channel. Provide per-type quick styling, a caption template editor with property suggestions discovered from real entities, shape and icon pickers, colour controls, sizing, text placement and conditional formatting. Preview missing and heterogeneous property cases, not merely the currently selected ideal node.

Style changes update the canvas immediately, without moving the camera or restarting layout; geometry-affecting changes update collision/attachment geometry and may need a local adjustment. Pure paint/text colour changes should not touch the layout. Support undo/redo of presentation edits, reset to defaults and a clear indication of unsaved or temporary settings. Profiles can be switched without losing current exploration; highlight any geometry change. The legend should double as a type/category filter and report hidden or unknown categories. Use colour plus shapes/text for meaningful distinctions, including colour-vision deficiencies and light/dark themes.

### 10.6 Illustrative profile

The Phase 0 [styles fixture](../../investigations/phase0/fixtures/styles.json) used `relatevizStyles`, `nodes`, `relationships`, `match`, `colour`, `shape`, `caption` and `lineStyle`. The following extends that vocabulary for illustration. It is **not** an approved JSON schema, and field names, defaults, rule syntax and compatibility must be decided in V4.

```json
{
  "relatevizStyles": 1,
  "nodes": [
    {
      "match": { "label": "Person" },
      "shape": "circle",
      "colour": "#38a99a",
      "size": 36,
      "caption": "Name: {name}",
      "captionFallback": ["{displayName}", "{id}"],
      "labelStyle": {
        "placement": "below",
        "fontSize": 13,
        "fontWeight": 600,
        "colour": "#e2e8f0",
        "maxLines": 2,
        "visibility": "auto"
      }
    },
    {
      "match": { "label": "Service", "property": { "status": "down" } },
      "colour": "#e76e75"
    }
  ],
  "relationships": [
    {
      "match": { "type": "LIVES_IN" },
      "colour": "#8195ad",
      "lineStyle": "dashed",
      "caption": "LIVES_IN ({tenure})",
      "labelStyle": { "placement": "middle", "fontSize": 11 }
    }
  ]
}
```

Here `{id}` is an illustrative property placeholder, not an instruction to persist a session element ID. A real format must define safe metadata fallback separately. Validate profiles and provide actionable diagnostics with paths to bad fields. Version the format, define migrations/unknown-field handling, and preserve unsupported fields when round-tripping where safe. Malformed/unsupported configuration must not crash exploration or be silently overwritten.

## 11. Persistence: sidecars, ontology and memory

Follow [PROJECT.md §5](../PROJECT.md#5-visualisation-configuration), [ADR-0013](../adr/0013-visualisation-persistence.md) (proposed; V4 investigation [#18](https://github.com/zafnz/relateviz/issues/18)), [ADR-0014](../adr/0014-sidecar-files.md) and [ADR-0015](../adr/0015-schema-sources.md). Style persistence is not a new renderer-specific storage system.

```mermaid
flowchart TD
    A[Open database / connection] --> B{Explicit sidecar selected?}
    B -- Yes --> C[Selected sidecar destination]
    B -- No --> D{Existing adjacent sidecar?}
    D -- Yes --> E[Adjacent sidecar]
    D -- No --> F{RelateViz ontology style exists?}
    F -- Yes --> G[Ontology profile]
    F -- No --> H[Defaults / temporary memory]
    C --> I[Show active source]
    E --> I
    G --> I
    H --> I
    I --> J[Edit style in memory]
    J --> K{Existing writable active configuration?}
    K -- Yes --> L[Save back to active source]
    K -- No --> M[Ask for available destination or memory]
    M --> N[Explicitly chosen sidecar / ontology / memory]
```

This diagram describes selection intent. Handle missing, malformed, unsupported and unwritable profiles as distinct states; an explicitly selected missing file is a destination candidate, not an existing writable configuration. Never silently fall through a malformed active file or merge an ontology profile into it.

- **Memory:** available in all modes, including read-only, with no persistent write. Use for temporary experiments or when the user cancels storage selection.
- **Sidecar:** first-class versioned portable JSON; native discovery of `<store>.relateviz.json` (file or directory store), or explicit `--ui-format FILE`, including remote targets. The native endpoint is restricted to the one configured file, authenticated and uses atomic saving subject to ADR-0014 checks. Do not create a sidecar at startup. Refuse overwrite of malformed or read-only files or writes to an unwritable directory. A static browser deployment uses import/export, not native filesystem access.
- **Ontology:** use the namespaced `relateviz` extension only when capability and permissions allow. Read the current canonical document before updating only owned fields; preserve all unrelated semantic content, unknown fields and other extensions. Saving styles never applies the ontology, changes enforcement or introduces data nodes/relationships. A metadata-only ontology may be created only after the user explicitly chooses it. Concurrent document replacement can lose updates; follow the V4 investigation and disclose the limitation or provide conflict handling where feasible.

Explicit sidecar takes precedence, otherwise an existing adjacent sidecar, otherwise an existing embedded profile, otherwise defaults. Show source and destination clearly; do not merge distinct profile sources. When an existing writable configuration is active, save back to that source by default, not a different one. If there is no active writable destination, prompt before creating anything and show only available options; cancellation or choosing memory writes nothing. A writable database is not consent. An ontology that is unavailable because capability is disabled is not an absent ontology. A read-only database may still use memory or sidecar styling. Respect committed/read-only ontology documents and offer alternative destinations when the active one cannot be saved.

Alternative profiles, browser import/export and shareable/version-controlled styles are V4 requirements from the wishlist. User-wide defaults are separate from the database-specific active profile; their storage and merge semantics need an explicit design. Avoid storing runtime buffers, transient selection, credentials, database data or element IDs inside portable style JSON.

## 12. Exploration workspaces and editing

Session state includes loaded entities, expansion provenance, positions, pins, visible filters, visual groups, annotations, selection, viewport and navigation history. These are useful independently of database writes. Support reversible presentation commands and navigation back/forward in the session; distinguish camera history, exploration undo, layout undo, style undo and database mutation undo. Future replay may show how a graph was explored.

Longer-term, named workspaces, saved layouts, annotations, bookmarked regions, named selections and shared investigations can preserve the user's work. **Do not persist element IDs across sessions**, per ADR-0011. Persistent entity-specific layouts, bookmarks, replay and workspace restoration are contingent on a separate approved identity design (for example explicitly configured stable domain keys with validation, or a clearly marked portable snapshot independent of live identity). Arbitrary databases have no guaranteed durable key; relationships may have none. A workspace must not accidentally bind an old position to a different entity. Session-only state is viable without solving this problem. General style rules and non-entity-specific configuration can already be saved via V4.

V3 editing is separate: create, inspect, select, update and delete actual nodes/relationships through the mutation service in accordance with [ADR-0012](../adr/0012-graph-mutation.md). Virtual items, aggregate edges and schema entities never become directly editable data entities. Presentation selection and hit-testing must support later editing handles and preview geometry, but not implement V3 before its scope. After successful mutations refresh relevant entities; on failure leave actual graph state consistent. Presentation drag never changes a property, node label or relationship endpoint.

## 13. Performance and graceful scaling

Start by measuring the simplest implementation on representative inputs. Do not optimise for the hypothetical worst case before the core interaction is working. Performance depends on node count, edge count, degree distribution, property volume, label count, screen resolution, browser and device, not just one `N`.

Potential techniques (not a mandated implementation stack): Canvas 2D or GPU drawing, instancing/batched draw calls, compact indexed geometry, workers for expensive layout, approximate repulsion (Barnes–Hut or similar), multilevel layout, adjacency indices, spatial indices for picking and collision, viewport culling, screen-space label placement, adaptive detail, progressive graph insertion, dirty-region or incremental updates, bounded per-frame computation and interruptible tasks. Reuse geometry and text measurements where practical. GPU layout and WebGPU are possible later investigations, not V2 requirements. Avoid making native code necessary for core browser functionality.

Prioritise pan/zoom and direct manipulation over simulation quality; render current geometry while a background layout is computing. No animation should be required for correctness. Respect browser context loss, disposal, worker cancellation and reduced motion. Provide an explicit stop or lower-detail mode before the page becomes unusable. A loading limit must be visible and must not be represented as an empty or complete graph.

### Measurement ladder (proposed experiments, not release gates)

| Fixture | Illustrative size | Question |
| --- | ---: | --- |
| Small interactive graph | 30–100 nodes, 50–300 edges | Does interaction feel immediate and predictable? |
| Everyday exploration | 100–1,000 nodes, 500–5,000 edges | Does incremental expansion preserve spatial context? |
| Large sparse graph | 10,000 nodes, 30,000–100,000 edges | Which rendering and layout techniques are needed? |
| Dense graph | 1,000 nodes, up to roughly 1,000,000 edges | Which representation and storage strategy remain meaningful and responsive? |
| Large overview | 100,000+ nodes, varying edge count | Can aggregation, querying and drill-down avoid loading or drawing everything? |

A small graph with many parallel edges, giant labels or one high-degree node may be harder than a much larger sparse graph. Include adversarial fixtures at each size. Choose actual V2 supported budgets and reference hardware/browser after the initial investigation; record cold-start and incremental timing, frame-time percentiles, input latency, memory/peak allocation, layout settling and picking correctness. Report loaded versus rendered counts. A future target of roughly 1,000 nodes being effortless, 10,000 comfortably interactive and 100,000 navigable with abstraction is an aspiration, not a measured capability or commitment. The million-edge example is specifically a later milestone or investigation.

## 14. Development sequence and scope

These are renderer capability slices, not new RelateViz version numbers. Existing V2–V5 scope in PROJECT.md/WISHLIST.md remains authoritative. Additional ideas require explicit prioritisation and issue creation. A capability described here is not automatically in scope for V2 or V4.

| Slice | Scope | Result |
| --- | --- | --- |
| A — V2 canvas foundation | Real graph rendering, force-directed layout, stable additions, pan/zoom, selection, drag/pin, custom-rendered glyph foundation, direction, loops and parallel edges | A pleasant, useful interactive canvas for ordinary graphs |
| B — V2 exploration | Existing V2 wishlist: query/path results, schema reuse, discovery, bounded neighbour expansion/collapse, filters, search, property inspector, stable identity | A useful general-purpose explorer |
| C — V3 integration | Editing actions and synchronisation; keep renderer/projection distinct from mutations | A visual graph editor |
| D — V4 designer | Entire existing V4 wishlist, including rules, captions, formatting, rich appearances, profiles, sidecar/ontology/memory persistence | A configurable visual language for arbitrary data |
| E — Later complexity management | More advanced semantic zoom, groups, aggregation, minimap, advanced expansion, lenses, alternative layouts, workspaces subject to identity design | Larger graphs become comprehensible |
| F — Later analytical and extreme-scale work | Mixed layouts, pattern search, analysis, dense graph/matrix, hierarchical overview, replay, GPU layout where justified | Powerful exploration without assuming a friendly graph |

Cheap foundational improvements such as label culling, fit selection or freezing simulation may fit V2 if explicitly agreed. Do not delay V2 for full general-purpose grouping, a style authoring language, durable workspaces, community detection, WebGPU, dense-graph support or every layout algorithm. Design enough of the extension boundary to keep these plausible; avoid implementing speculative frameworks.

### 14.1 Investigation before renderer technology decision

Create an investigation issue and a disposable prototype under `investigations/<issue>-<slug>/` in accordance with AGENTS.md and ADR-0018. Compare reasonable rendering/layout approaches with identical data and interaction tests. Evaluate browser-only deployment, Apache-2.0-compatible dependency licensing, offline packaging, strict TypeScript, custom shapes/text, picking, parallel edges, stable incremental layout, accessibility, worker compatibility, testability, memory and frame times. Compare the simplest viable solution against more scalable options; do not choose a renderer solely by a maximum-node-count demo. Document dependencies and trade-offs in proposed ADRs rather than making a decision in this brief.

Suggested first prototype: ordinary-sized connected/disconnected graphs; drag and pin; expand an anchored node without disrupting unrelated regions; inspect overlapping/parallel edges; change node geometry and a caption without rewriting the renderer. Include a high-degree fixture that triggers limits safely. Larger benchmarks are useful evidence only when they do not derail the initial implementation.

### 14.2 Candidate ADR subjects

- Renderer and layout technology, core/UI boundary and dependency selection.
- Exploration graph versus visual projection, identity mapping, selection and expansion provenance.
- Incremental layout, pinning/anchoring semantics and command lifecycle if these constitute significant public behaviour.
- V4 style model, rule precedence, caption grammar, geometry and rendering contract.
- V4 persistence findings from issue #18; revise/supersede the existing proposed design if necessary, preserving ADR history.
- Durable workspace/entity matching, if pursued later; no persistence of element IDs under the current decision.
- Density-aware projection and extreme-scale approach, when evidence justifies it.

Read [adr-info.md](../adr-info.md) before drafting. Use `DRAFT-<slug>.md` and the repository's number minting process; agents may not accept their own proposals. No new ADR is approved by this document. Implementation governed by an ADR must not merge before it is accepted. Do not create all of these ADRs merely because they appear here; split decisions only where useful.

## 15. Verification scenarios

Use deterministic, seeded synthetic fixtures and known graph ground truth. Test pure state transitions, typed values, styles and graph projection separately from browser rendering; browser checks should cover actual input events and visual behaviour. Use snapshots with tolerances for layout and visual checks rather than relying on exact floating-point coordinates across devices. Record environment, seed, counts, timings and failure modes. All long-running harnesses must have an explicit timebox per AGENTS.md.

| ID | Scenario | Expected result / release relevance |
| --- | --- | --- |
| R01 | Isolated and unlabelled nodes, disconnected components, cycles, self-loops | Correctly represented and selectable; V2 |
| R02 | Distinct parallel and opposing directed edges, including repeated types and multiple self-loops | Separate curved paths, correct target arrowheads, captions and independent picking; a single connection can remain straight; no accidental merging; V2 |
| R03 | Same entity in multiple results, nested values and paths | Deduplicated using ADR-0011; V2 |
| R04 | Drag/pin and expand nearby graph | Pinned positions remain exact; unrelated regions do not reset; camera remains stable; V2 |
| R05 | Collapse overlapping expansion memberships | Shared retained entities survive; no database mutation; V2 |
| R06 | A supernode or result exceeding a configured budget | Bounds, cancellation and honest partial-result state; V2 safety, not full-scale support |
| R07 | Virtual observed schema and declared schema with overlapping IDs | Distinct result identities; no data-edit actions; V2 |
| R08 | Unknown, missing, null, heterogeneous and oversized properties | Sensible safe default rendering, exact inspector types; V2; expanded formatting in V4 |
| R09 | Move/change focus/filter/zoom then restore | Selection, identity and geometry remain coherent; V2 baseline, later advanced modes |
| R10 | Change a node's colour versus shape or size | Paint-only change does not re-layout; shape updates geometry without resetting camera; V4 |
| R11 | `{name}` vs `Name: {name}`, arbitrary keys, escaping, multiple labels and missing values | Deterministic safe captions and precedence; V4 |
| R12 | Conditional formatting, caption placement and multi-line labels | Correct resolved channels; edge attachment, picking and label readability; V4 |
| R13 | Sidecar absent, selected missing, malformed, unwritable or competing ontology config | Source precedence and explicit creation consent; no silent overwrite; V4 |
| R14 | Save embedded styles with unrelated metadata and constraints | Only owned metadata changes; no ontology apply or graph mutation; V4 |
| R15 | Static frontend, read-only database and unavailable ontology capability | Memory/import/export and supported storage remain usable; V4 |
| R16 | Group collapse/expand, bundled/aggregated relationships | Exact provenance and counts, restored positions, no false edges; later |
| R17 | Dense random/complete-like graph without natural communities | Responsive bounded overview/focus/matrix, disclosed sampling or truncation; later |
| R18 | Workspace restored with deleted/changed entities | Never resolves an old session ID to a new entity; later, blocked on identity design |
| R19 | Browser resize, device-pixel ratio, keyboard navigation, context loss | No inaccessible selection or incorrect picking; applicable throughout |
| R20 | Analysis on loaded graph versus database-wide graph | Scope, limits and provenance explicit; later |
| R21 | Two connections with identical element ID strings, late expansion response | No cross-session mixing; V2 |
| R22 | Rule with untrusted text, asset reference or invalid predicate | No script execution, external fetch or unsafe markup; V4 |
| R23 | Drag, pin, zoom and expand the curved-edge reference topology (four links between one pair, reciprocal direction, single links and two loops) | Stable fan-out, correct boundary attachments and tangent-aligned arrowheads, readable captions at usable scales, correct hit-testing and no unintended lane swaps; V2 |

Assess spatial stability with fixed seed and a documented tolerance for displacement of unaffected nodes, not a subjective screenshot alone. Measure input responsiveness during layout and query insertion, and verify selection after animation. Include screenshots for ordinary sparse graphs and dense projections. Do not turn later scenarios into mandatory V2 gates without a maintainer decision.

## 16. Agent hand-off

This document is a design reference for agents, not a single implementation task. For each task:

1. Read PROJECT.md, the relevant WISHLIST.md section, AGENTS.md, this document and applicable ADRs.
2. State the version/stage and the specific capability being worked on. Identify existing decisions and potential conflicts.
3. Investigate uncertain technology or interaction choices with a small reproducible prototype; record evidence and failures.
4. Draft an ADR where required; obtain maintainer approval before implementation merges. Do not treat mockups or sample JSON as accepted API contracts.
5. Split implementation into narrow issues with observable acceptance criteria, dependency ordering, relevant fixtures and explicit non-goals. Link the design section and ADRs.
6. Verify actual user interaction, not merely a screenshot or unit-test success; record limitations and follow-up ideas without widening the task.
7. Add short wishlist entries or issue links for newly approved work; do not silently rewrite the project specification or expand a release.

Suggested link in the AGENTS.md documentation-reading section (maintainer to review):

```markdown
- `docs/renderer/DESIGN.md`: proposed graph renderer and visual exploration design.
  Read for canvas, layout, graph projection or visualisation designer tasks.
  Its future ideas do not expand the current release or supersede accepted ADRs.
```

Suggested initial investigation issue title: **Investigate production graph renderer and incremental force-directed layout**. Objective: establish the simplest approach that meets the V2 canvas requirements while allowing future custom glyphs, visual projection, semantic detail and V4 styling. Explicit non-goals: production V4 editor, million-edge performance, GPU layout, advanced analytics and persistent workspaces.

## 17. Reference documents and open decisions

Repository references checked in December 2026: [PROJECT.md](../PROJECT.md), [WISHLIST.md](../WISHLIST.md), [AGENTS.md](../../AGENTS.md), [ADR-0010](../adr/0010-graph-value-representation.md), [ADR-0011](../adr/0011-graph-identity.md), [ADR-0012](../adr/0012-graph-mutation.md), [ADR-0013](../adr/0013-visualisation-persistence.md), [ADR-0014](../adr/0014-sidecar-files.md), [ADR-0015](../adr/0015-schema-sources.md), [ADR-0018](../adr/0018-repository-layout.md), [Phase 0 results](../../investigations/phase0/RESULTS.md) and [example styles fixture](../../investigations/phase0/fixtures/styles.json). Check current versions before implementation.

Open decisions: rendering/layout technology; exact V2 budgets and hardware targets; anchored drag defaults; projection interfaces; overlap and grouping policy; template grammar and rule precedence; profile versioning; global-default storage; durable identity; later dense-graph representations; accessibility and input-device specifics. This brief makes recommendations but does not claim benchmarks or investigations have already been performed.
