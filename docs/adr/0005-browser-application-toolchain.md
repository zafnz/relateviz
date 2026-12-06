---
type: adr
area: web
date: 2026-12-06
name: 0005-browser-application-toolchain
status: proposed
tags:
  - frontend
  - build
  - typescript
title: Build the browser application with strict TypeScript, Vite and React
---

# ADR-0005 — Build the browser application with strict TypeScript, Vite and React

## Context

`docs/PROJECT.md` puts the product logic in the browser application and
leaves its language, build tooling and UI framework open (sections 3.2 and
9). The Phase 0 page was plain JavaScript with no build step, and a script
copied prebuilt library files into place. That suited a disposable page.

The production application has to meet these constraints:

- The same build runs embedded in the native executable and as static
  files from an ordinary web server (`docs/PROJECT.md` section 3.4), at
  whatever path it is served from.
- It works offline. Every asset is bundled and nothing comes from a CDN.
- Libraries come through npm and need no system packages.
- Every bundled library is compatible with Apache-2.0. A distributed
  executable needs a third-party notices file that covers the bundled
  JavaScript, and Phase 0 produced none ("Other findings" in
  [RESULTS.md](../../phase0/RESULTS.md)).
- It handles values that plain JavaScript gets wrong silently, such as
  64-bit integers (T03 and G03 in RESULTS.md).
- It grows from an explorer in V2 into editors for graph data, styling and
  ontologies in V3 to V5, which are mostly forms and panels around one
  graph canvas.

A throwaway comparison in December 2026 wrote the same small application
seven ways, starting from the official Vite templates: with no framework,
and with React, Preact, Svelte, Solid, Vue and Lit. Each had a canvas graph
view driven by a force layout, a filterable node list, an editable property
inspector and a Bolt driver loaded on demand. The graph view, the data
model and the driver code were shared, unchanged, by all seven. The
versions were Vite 8.4, TypeScript 7.0, React 19.3, Preact 11.3, Svelte
5.60, Solid 2.0, Vue 3.5 and Lit 3.3, on Node.js 26. The code was
disposable and is not kept.

All seven type-checked under strict settings, built, and passed the same
Chromium run: served from a subdirectory of a plain static server, under a
content security policy that allows scripts only from the page's own
origin. In every version except Lit's, the type checker caught the same
three errors placed deliberately in component markup. What separated the
candidates was this:

| | Runtime added to the bundle, gzipped | Type checker |
| --- | --- | --- |
| No framework | none | TypeScript 7 compiler |
| Preact | 5 kB | TypeScript 7 compiler |
| Lit | 7 kB | TypeScript 7 compiler, which does not check template bindings |
| Solid | 14 kB | TypeScript 7 compiler |
| Svelte | 17 kB | `svelte-check`, on TypeScript 6 |
| Vue | 25 kB | `vue-tsc`, on TypeScript 6 |
| React | 68 kB | TypeScript 7 compiler |

- TypeScript 7 is a new native compiler. Svelte and Vue components are
  checked by separate tools built on the previous compiler. Their
  templates pin TypeScript 6, and both tools failed when run with
  TypeScript 7 in its place. `svelte-check` documents an opt-in mode that
  needs both compilers installed; it was not tried.
- Lit templates are strings that the compiler does not read. It checks
  the TypeScript expressions placed in them, but not what each is bound
  to. Of five errors placed in the Lit version, it caught the two in
  ordinary expressions and missed the three in bindings between
  components: a property given the wrong type, a misspelled property name
  and a misspelled event name. A separate tool, `lit-analyzer`, caught the
  first two of those three in its strict mode. Its last release was in
  January 2024.
- An edit to a Lit component made the development server reload the whole
  page and lose the page's state. An edit to a React component was applied
  in place.
- Lit renders each component into its own shadow tree. Two of the browser
  checks, which query the page as a whole, did not see inside the
  components and had to be rewritten.
- The version with no framework needed hand-written update code to avoid
  losing input focus while typing.
- Solid 2.0 was three weeks old and changed the API of Solid 1. Preact 11
  was two months old.
- The React version was no longer than the others: 73 lines of component
  code, against 75 for Svelte, 85 for Vue and 136 for Lit.
- Vite bundled the Bolt driver from its npm package into a separate file
  of 113 kB gzipped, at the driver version Phase 0 tested. That is larger
  than any framework's runtime.
- Vite's built-in licence report listed the bundled packages, and no
  development-only ones, each with its licence text.
- Vite's development server forwarded the native endpoints, a streaming
  response and a WebSocket at the root path to a stand-in for the native
  host, while its own hot reload kept working. It rewrote `Host` and
  `Origin` to the native host's own, which the request checks that Phase 0
  added to the native host require (N09 in RESULTS.md).

## Decision

**Language.** The browser application is written in TypeScript and checked
with the compiler's `strict` setting and the further checks it offers
beyond that, such as flagging unchecked index access. The application's
TypeScript configuration file holds the list. A check is turned off only
when a dependency's own types cannot satisfy it. A type error fails the
build.

**Build.** Vite builds the application into a directory of static files.
What ships is compiled, bundled and minified JavaScript and CSS with
content-hashed file names. The shipped application contains no TypeScript
source and no compiler, and needs no Node.js to run. Vite does not check
types, so the build command runs the TypeScript compiler first. Libraries
are npm dependencies bundled into the output, and the output refers to its
own files by relative path.

**UI framework.** Components are written with React, in TSX. The
application is a client-side application only: it uses no server rendering
and no framework layered on React.

**Boundary.** Product logic is plain TypeScript that does not import
React: the transport adapters, the shared representation of values and
graph entities that Phase 0 arrived at (T03 and G01 to G04 in RESULTS.md),
discovery, and the graph model. Components call these modules and hold
only what the screen needs.

**Embedding.** The native build embeds the web build's output directory
at compile time. `cargo build` does not run npm. When the output directory
is missing it fails with a message that names the command to run. CI and
release builds run the web build and then the native build.

**Notices.** The third-party notices for the bundled JavaScript libraries
are generated from Vite's licence report of the bundled packages. The form
of the notices file as a whole is a separate decision.

The directory layout and the embedding mechanism are decided in
[issue #7](https://github.com/zafnz/relateviz/issues/7), the graph renderer
in [issue #5](https://github.com/zafnz/relateviz/issues/5) and the Cypher
editor in [issue #6](https://github.com/zafnz/relateviz/issues/6). The
linter, the test runner and any component library are not decided here.

## Alternatives

- **Plain JavaScript with no build step, as in Phase 0.** Nothing checks
  that a 64-bit integer is not treated as a number or that a missing value
  is handled. Libraries are copied in by a script, in whole, and their
  notices are collected by hand.
- **Ship TypeScript source and compile it at startup or in the browser.**
  The executable would have to carry a compiler.
- **No UI framework.** The comparison already needed hand-written update
  code for one small form. The V3 to V5 editors would grow that into a
  framework of the project's own, where the project rules prefer existing
  libraries.
- **Svelte.** The smallest established option, and no more code than
  React in the comparison. Its components need a second type checker that
  does not yet run on the current compiler, so components and product
  logic would be checked by different tools on different compiler
  versions.
- **Vue.** The same second checker as Svelte, with a larger runtime and
  more component code in the comparison.
- **Preact.** The same component model as React at a fraction of the
  size. Size is not a constraint here, given the driver and a native
  executable of several megabytes. Libraries written for React reach
  Preact through a compatibility layer, and version 11 was two months old.
- **Solid.** Version 2.0 was three weeks old, and its API differs from the
  version 1 that most existing examples and libraries are written for.
- **Lit.** A mature library with the second smallest runtime, and no
  build step beyond the TypeScript compiler. The compiler does not check
  the bindings between components, which is where a strictly typed
  application most needs checking, and the tool that does is a second
  checker with no release in almost three years. It also needed the most
  component code, and gives up in-place updates during development.
- **Another bundler.** None was compared. Vite met every need in the
  comparison, so nothing prompted a wider search.
- **Run the web build from Cargo's build script.** One command would
  build everything. It would also put network access and a Node.js
  toolchain inside every `cargo build`, slow down Rust-only work, and
  surprise anyone packaging the crate.
- **Commit the built files.** Generated files in the repository drift from
  their source and bloat every change that touches the application.

## Consequences

Building RelateViz needs Node.js and npm as well as the Rust toolchain;
running it needs neither. Both are already required development tools. A
developer working only on the native code still runs the web build once.

The native build embeds whatever the output directory holds, so a stale
web build is embedded without complaint. Release and CI builds always
build the web application first.

React's runtime is about 60 kB larger, gzipped, than the smallest option.
Components written for React depend on it, so replacing it later means
rewriting the components. The boundary keeps that to the components:
product logic can be tested without React or a browser, and survives a
change of framework.

Mistakes in the dependencies of React effects are a known source of bugs.
Whichever linter is chosen needs to check them.

TypeScript 7 does not offer the programming interface that many tools
built on earlier compilers use. Such tools may not work with it yet, which
narrows the choice of linter.

The Bolt driver is bundled from its npm package instead of a copied
prebuilt file. It can be loaded only when a Bolt connection is first
made, so a session that uses only HTTP need not load it. Relate speaks
only certain Bolt versions (T03 in RESULTS.md), so a driver upgrade has to
be checked against them.

File names carry a content hash, so the native host can let browsers
cache them indefinitely, and must not let them cache the page that names
them.

The notices for the bundled JavaScript libraries need no hand-maintained
list.

## Verification

The comparison above covered the build, static hosting from a
subdirectory, the content security policy, the licence report and the
development server, against a stand-in for the native host. In V2:

1. The build command fails on a type error in a component and on one in a
   product-logic module.
2. Served from a subdirectory of a plain static server with no other
   network access, the application starts, and requests nothing outside
   its own origin until the user connects to a database.
3. `cargo build` with no web build output fails with a message naming the
   command to run, and does not start npm.
4. The executable, run from an empty directory with no Node.js on `PATH`,
   serves the application.
5. Through the development server and a real native host, the session
   endpoint, the heartbeat, an HTTP query and a Bolt query all work while
   hot reload is active, with the native host's checks unchanged.
6. No product-logic module imports React.
7. Every package in Vite's licence report appears in the third-party
   notices that ship with the executable.
