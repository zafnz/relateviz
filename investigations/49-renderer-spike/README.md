# Issue #49: off-the-shelf graph renderers for V2

Disposable spike for
[issue #49](https://github.com/zafnz/relateviz/issues/49), feeding the
renderer decision in [issue #5](https://github.com/zafnz/relateviz/issues/5).
The maintainers have decided that V2 uses an off-the-shelf renderer for now
and that RelateViz will later get its own, so the question is which library
meets the V2 visualiser requirements with the least custom code.

Each candidate is wrapped in the same small adapter interface (see the
header of `src/harness.js`), and the same Playwright checks run against
each, December 2026:

| Adapter | Library | Layout |
| --- | --- | --- |
| `force-graph` | force-graph 1.52.1 (2D canvas) | its built-in d3-force |
| `vis-network` | vis-network 10.1.5 (2D canvas) | its built-in Barnes-Hut physics |
| `cytoscape` | Cytoscape.js 3.35.0 (2D canvas) | d3-force 3, driven by the adapter |
| `cytoscape-webgl` | Cytoscape.js 3.35.0, `webgl: true` | d3-force 3, driven by the adapter |
| `sigma` | sigma 4.0.6 with graphology 0.26 (WebGL) | graphology ForceAtlas2 in a web worker |

Every adapter draws nodes with custom code where the library allows it: a
disc in the first label's colour, a ring per further label, and a caption.

## Run

```sh
npm ci
npm run build
timeout 1800 node scripts/run.js [adapter ...]
```

`scripts/run.js` serves the build on port 4949 and writes
`evidence/<adapter>.json` and screenshots. `timeout 900 node
scripts/touch.js [adapter ...]` runs the touch checks under phone emulation
and writes `evidence/touch.json`. It needs Playwright's Chromium
(`npx playwright install chromium`).

To try an adapter by hand in a real browser, run `npm run preview` and open
`http://127.0.0.1:4949/?r=<adapter>&n=500&m=1000` (or `&fixture`). The
corner shows the frame rate; `g` or the + button adds 20 nodes, and `x` or
the − button removes 20. To open it from another device by host name, start
the preview with that name in `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS`.

## What the checks do

- **Features**, on a fixture with three parallel and one opposing
  relationship between two nodes, two self-loops on one node, a node with
  two labels, an isolated node and a second component: click every node and
  relationship at a point on its drawn shape and check the selection; drag
  a node and check it stays pinned while the layout runs; pin a node through
  the API; remove nodes.
- **Incremental layout**: 200 nodes and 400 relationships, laid out for
  8 s; then 20 nodes are added, as an expansion would. Movement of the
  existing nodes is reported as a fraction of the graph's diagonal, beside
  the movement over the same time with no change.
- **Performance**: 100/200, 500/1000 and 2,000/5,000 nodes and
  relationships. Frame rate for 5 s while the layout runs, then for 3 s of
  continuous zoom and pan with the layout stopped.

The browser is headless Chromium with software rendering (SwiftShader for
WebGL, CPU raster for 2D canvas) on a 12-core aarch64 container. Absolute
numbers are lower than on a desktop GPU; compare them with each other only.
GPU-accelerated 2D canvas over SwiftShader stalled for seconds per frame,
so the runner turns it off.

## Findings

### Results

Frame rates in frames per second: while the layout runs, then while zooming
and panning. "Add" is the time to add the graph and draw the first frame.

| Adapter | 100/200 | 500/1000 | 2,000/5,000 | Add at 2,000 | Bundle (gzip) |
| --- | --- | --- | --- | --- | --- |
| `force-graph` | 60, 60 | 60, 60 | 50, 50 | 28 ms | 77 KB |
| `vis-network` | 45, 45 | 9, 11 | 7, 36 | 614 ms | 160 KB |
| `cytoscape` | 57, 60 | 27, 56 | 5, 60 | 950 ms | 143 KB (with d3-force) |
| `cytoscape-webgl` | not valid: see below | | | | |
| `sigma` | 34, 42 | 21, 20 | 13, 6 | 84 ms | 115 KB |

Every adapter except `cytoscape-webgl` passed the drag, pin and remove
checks, and selected every node and every parallel and opposing
relationship. Every self-loop was selected except one in `force-graph`
(see below). Adding 20 nodes to a settled 200-node graph moved existing
nodes by a median of 2 to 6% of the graph's diagonal in every adapter; none
restarted the layout. Licences are all compatible with Apache-2.0 (MIT,
ISC, BSD-3-Clause, and Apache-2.0 or MIT for vis-network).

### force-graph

- **Custom drawing:** a Canvas 2D callback per node and per relationship,
  with full freedom. Relationship labels have to be drawn this way; there
  are no built-in labels.
- **Parallel relationships and loops:** supported through a per-link
  curvature, but the adapter has to assign it (about 25 lines shared with
  `vis-network`). Self-loops point in a fixed direction per loop and do not
  avoid neighbours: in the fixture one loop lay across another
  relationship, so the click at its midpoint selected that relationship.
  Orienting loops into free space would be adapter code.
- **Layout:** d3-force, kept running; adding data through `graphData` keeps
  positions. Pinning uses d3's `fx` and `fy`.
- **Performance:** the fastest in every size, and the smallest bundle.
- The force settings needed tuning (link distance, charge) to keep parallel
  relationships apart; the defaults pack nodes too closely.

### vis-network

- **Custom drawing:** a Canvas 2D `ctxRenderer` per node. Relationship
  labels, arrows and self-loops (with size and angle per loop) are built in.
- **Parallel relationships:** per-edge curve type and roundness, assigned by
  the adapter.
- **Layout:** built-in physics; adding to its data sets keeps positions,
  though the layout keeps moving slightly while it stabilises.
- **Performance:** the slowest of the canvas renderers from 500 nodes, both
  during layout and when idle, and the largest bundle.

### Cytoscape.js

- **Custom drawing:** no drawing hook. Nodes are styled by properties, or
  drawn as images; the adapter draws each node as an SVG data URL.
- **Parallel relationships, loops and labels:** fully automatic and the
  best looking of the candidates, with labels that follow the edge.
- **Layout:** Cytoscape's layouts run to completion; none runs continuously
  and accepts new elements. The adapter runs d3-force itself and copies
  positions into Cytoscape on every tick, which is what makes the layout
  slow at 2,000 nodes (5 fps), although interaction stays at 60 fps.
- **WebGL renderer (`webgl: true`):** experimental. Image nodes were not
  drawn, nor were most node and relationship labels; at 2,000 nodes the
  page threw errors and drew nothing, so its frame rates are not valid.

### sigma.js

- **Custom drawing:** WebGL only. Extra drawing is a GLSL layer; the adapter
  draws a fixed number of label rings as shader attributes. There is no
  Canvas 2D hook.
- **Parallel relationships, loops, labels, arrows, picking, drag:** built
  in to sigma 4.
- **Layout:** ForceAtlas2 in a worker. Adding or removing elements restarts
  the worker, keeping positions but not velocities; keeping dragged nodes
  pinned needed internals of the layout supervisor.
- **Performance:** limited here by software WebGL; the main thread was
  mostly idle, so a real GPU is likely much faster but was not measured. A
  fresh page stalled for 1 to 2.5 s once, outside JavaScript, while label
  rendering warmed up; the adapter hides this behind 4.3 s of warm-up in
  `create()`. sigma treats two clicks within 300 ms anywhere as a
  double-click and zooms; the adapter shortens that window.
- Several adapter functions depend on sigma internals (edge geometry, the
  layout supervisor), which makes upgrades riskier.

### Summary

For an interim renderer that RelateViz will later replace:

- **force-graph** meets every requirement, was the fastest at every size,
  and is the smallest. Its gaps are relationship labels, curvature
  assignment and loop placement, all small amounts of Canvas 2D code in the
  adapter. Its model (d3-force plus Canvas 2D drawing callbacks) is also the
  model a RelateViz renderer would most likely start from, so adapter code
  carries over.
- **Cytoscape.js** draws relationships best with no custom code, but has no
  custom drawing and no continuous layout, and its WebGL renderer is not
  ready.
- **sigma.js** has the most built in, but custom drawing means GLSL, the
  incremental layout needs internals, and its speed was not shown here.
- **vis-network** is complete but slowest.

### Touch

Under phone emulation (412×915 CSS pixels, pixel ratio 2.625), every
library selected nodes and relationships by tap, dragged and pinned a node
with one finger, and zoomed with a two-finger pinch, with no extra code.
Tap selection matched the mouse results: `force-graph` missed the same
self-loop, and `cytoscape` missed one self-loop by selecting its node. At
500/1000 with the layout running, frame rates were 55 (`force-graph`), 30
(`sigma`), 20 (`cytoscape`) and 6 (`vis-network`).

Not measured: real GPUs, real phones, memory, and accessibility.
