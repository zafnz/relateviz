# RelateViz

## 1. Introduction

RelateViz is an open-source, browser-based graph database explorer and editor for Relate. It provides an interactive interface for
inspecting graph data, executing Cypher queries, discovering database structure, editing graph entities, customising visualisations and
managing ontologies and schemas.

RelateViz is intended to work with arbitrary Relate databases without prior knowledge of their data model or domain. It supports both local
embedded databases and existing network-accessible Relate servers.

The primary distribution is a standalone command-line executable containing the web application. Running the executable starts a local HTTP
listener, prints its URL and attempts to launch a browser. When supplied with a local database, RelateViz opens it and connects the
application automatically. A database URL on the command line prefills the connection screen for a direct browser connection.

The web application should also be usable independently of the executable, as a static application connecting directly to a compatible
database server.

RelateViz targets Relate exclusively. Compatibility with Neo4j or other databases implementing compatible protocols is not prohibited, but
is not a development requirement. Features that depend on Relate-specific capabilities may be unavailable when connected to another
database.

The project is licensed under the Apache License, Version 2.0 (Apache-2.0). Reused code, dependencies and bundled assets must be compatible
with that licence and retain any required attribution and notices.

## 2. Development vision

Development is incremental. Each version extends the capabilities of the preceding version. The project does not require a separate
production V1 release: the minimal explorer originally envisaged for V1 is incorporated into Phase 0.

### Phase 0 — Technical feasibility

Establish that the native executable, browser application and Relate database interfaces can support the intended product. Produce a minimal
end-to-end prototype capable of opening a database, executing queries, discovering its structure and rendering a small graph.

Investigate the available communication interfaces and verify the capabilities needed by subsequent versions. Resolve significant
architectural uncertainties before investing in the production graph visualiser.

### V2 — Graph explorer

Provide an interactive explorer for graph data, observed schema, declared graph types and stored ontologies. Users can execute Cypher,
inspect results and navigate the graph without needing to know its structure in advance.

The graph visualiser uses a physics-driven layout, supports direct interaction with nodes and relationships, and accommodates custom node
rendering. It should support incremental exploration, selection, neighbour expansion and inspection without unnecessarily resetting the
layout.

Schema and data visualisation share the rendering capabilities where practical. Observed structure, enforced schema and declared ontology
remain distinguishable.

V2 is delivered in stages. Each stage has a GitHub milestone of the same name that tracks its issues.

1. **Stage 2.1 — Base infrastructure:** The native executable builds, serves the bundled web application and launches a browser, and the web
   application builds and displays a basic shell. No database connectivity is required.
2. **Stage 2.2 — Basic Relate connectivity:** The web application connects to a Relate database over HTTP, Bolt or both, through embedded
   hosting and direct connections, and runs Cypher queries with text-only results.
3. **Stage 2.3 — Graph UI working:** Query results render as an interactive graph. Users can select and expand nodes and inspect the
   properties of nodes and relationships. This stage reaches basic explorer functionality.
4. **Stage 2.4 — Features:** The remaining V2 features that are not part of the core explorer, as listed in [WISHLIST.md](WISHLIST.md).
5. **Stage 2.5 — Release candidates:** Release candidates are built and tested, and the remaining issues that block a V2 release are
   resolved.

### V3 — Graph editor

Extend the explorer to support interactive creation, modification and deletion of nodes and relationships, including labels and properties.
Users can modify a graph directly through the interface rather than writing Cypher for every operation.

Editing must respect database access permissions and enforced constraints. Operations involving multiple dependent changes should be atomic
where the database interfaces permit it. Changes to relationship types or endpoints may require recreating the relationship.

Undo and redo are not required. The implementation should avoid unnecessarily obstructing future undo support, without introducing a
command-history framework or event-sourcing architecture for hypothetical requirements.

### V4 — Visualisation designer

Allow users to customise the presentation of graph entities independently of their underlying data. This includes node colours, shapes,
sizes and captions; relationship colours, line styles and captions; and property-driven or conditional formatting.

For example, users may display a selected property as a node's caption, render different node labels using circles or rectangles, display
particular relationships as dotted lines, or include a relationship property in its caption.

Visualisation configurations can be retained in memory, saved as JSON sidecar files, or stored in the database's ontology metadata where
supported. Sidecar files are a first-class persistence mechanism, not merely a fallback for databases without ontology support.

### V5 — Ontology and schema editor

Provide visual tools for creating, inspecting and modifying ontology definitions and enforced graph schemas, including node and relationship
types, property definitions, indexes and constraints.

The editor distinguishes the stored ontology, the enforced graph type and the structure observed in existing data. Users can understand the
relationship between them, derive initial definitions from existing data, and explicitly apply changes that affect database enforcement.

Ontology editing must not imply that every semantic definition is an enforced constraint. The interface must reflect Relate's actual
validation and enforcement capabilities.

## 3. Architecture

### 3.1 Native executable

The native executable is expected to be implemented in Rust, primarily to allow direct use of the Relate engine and its existing server
libraries. This is a practical integration choice rather than a requirement that application functionality be written in Rust.

Its responsibilities are:

- Serving bundled web application assets and managing the native application session.
- Opening existing local Relate databases, creating databases explicitly when requested, and hosting them through Relate's network
  interfaces.
- Exposing optional standard HTTP and Bolt listeners for other database clients.
- Launching the browser, reporting listening URLs and managing process lifetime.
- Providing narrowly scoped filesystem access for visualisation configuration files.

RelateViz should reuse upstream Relate server implementations where practical rather than implement its own database protocol or launch
`relate serve` as a separate subprocess. Local hosting should use a single embedded database instance shared by the enabled listeners.

The executable should contain the frontend assets and require no separate application server, Node.js runtime or Relate executable at
runtime. Platform support and packaging details can be determined during development.

### 3.2 Browser application

The application is implemented primarily in JavaScript or TypeScript. Query execution, result interpretation, graph exploration, rendering,
graph editing, schema and ontology operations, and visualisation configuration are principally browser-side responsibilities.

When deployed independently as static files, the application can connect directly to compatible HTTP or Bolt endpoints, subject to browser
security policies, server configuration and network reachability. It must not require a RelateViz-specific backend for these direct
connections.

The application detects native capabilities such as adjacent sidecar access and exposes them when available.

The application should share graph exploration and editing logic across transports. HTTP and Bolt may have separate connection,
serialisation and transaction-handling code, but support for both should not require duplicate implementations of application features.
Protocol-specific information may be exposed in the connection interface, status and diagnostics where useful.

A small shared representation of query results and graph entities is appropriate where necessary. A comprehensive transport framework or
general-purpose database abstraction is not a project objective.

### 3.3 Network interfaces and single-port operation

RelateViz should reuse Relate's standard HTTP Query API and Bolt protocol, including the existing browser-compatible Bolt driver where
applicable.

When hosting an embedded database, the executable exposes the application and its database connection through a single externally accessible HTTP port.
Static assets, session endpoints, configuration access and database requests can share this listener. Database communication should use
relative or same-origin endpoints in this mode so it does not depend on a particular hostname or port number.

Single-port operation is particularly important for remote development environments, including VS Code Remote SSH, where the browser may run
on another machine and forwarded local port numbers may differ from the original remote port numbers.

The implementation may extend the upstream HTTP server or use a small reverse proxy in front of upstream listeners. Internal implementation
listeners are acceptable if they do not require additional externally forwarded ports. The precise approach is subject to Phase 0.

Bolt over WebSocket proxying through the UI listener is desirable if supported by the browser driver and upstream server. Raw TCP Bolt
clients may use an optional separate standard Bolt listener. RelateViz does not need to multiplex raw TCP Bolt and HTTP on the same port.

HTTP and Bolt should both be supported when their implementation cost is reasonable. If supporting both would introduce substantial
duplicated code or protocol-specific workarounds throughout the application, one transport may be prioritised. The initial transport choice
is a Phase 0 outcome.

### 3.4 Operating modes

RelateViz supports the following intended operating modes:

- **Static hosting:** The executable serves the application and opens its connection screen. The user can enter a database URL there or
  supply it on the command line. The browser connects directly to the selected server.
- **Embedded hosting:** The executable opens a local database and automatically connects the application through its hosted database
  interface.
- **Independent static application:** The frontend runs without the native executable and connects directly to a database. Native
  filesystem and process-lifecycle features are unavailable unless supplied by a compatible host.

The same web application is used in all modes.

## 4. Command-line interface

The following invocations describe the intended interface. Exact flag parsing and protocol-specific limitations will be confirmed during
development.

| Invocation | Behaviour |
| --- | --- |
| `relateviz` | Serve the web application and display a database connection screen. No database is opened automatically. |
| `relateviz mydb.rl` | Open an existing local database and automatically connect the UI, using a single exposed port where possible. |
| `relateviz ./mydb/` | Open an existing directory-based database. |
| `relateviz :memory:` | Create a temporary in-memory database. |
| `relateviz newdb.rl --create` | Explicitly create a new local database. |
| `relateviz mydb.rl --ui 8080 --http 9090 --bolt 1010` | Serve the UI on port 8080 and expose additional standard HTTP and Bolt listeners on ports 9090 and 1010 respectively. |
| `relateviz http://my.relate.server.com:8000/` | Prefill the connection screen with the HTTP URL. |
| `relateviz bolt://server:7687` | Prefill the connection screen with the Bolt URL. |
| `relateviz mydb.rl --ui-format sidecar.json` | Use the specified visualisation configuration file instead of automatic sidecar discovery. |

A supplied URL behaves exactly as if the user had typed it into the connection screen. The user can edit it, enter credentials and
connect. The database must be reachable from the browser. For example, after launching RelateViz over SSH, a database URL containing
`localhost` refers to the machine running the browser.

### 4.1 Options and defaults

| Option | Purpose |
| --- | --- |
| `--ui PORT` | Select the UI listener port. The default is an available port allocated dynamically. |
| `--http PORT` | Expose an additional standard HTTP database listener. |
| `--bolt PORT` | Expose an additional standard Bolt database listener. |
| `--host ADDRESS` | Override the default loopback listener binding. |
| `--no-browser` | Suppress automatic browser launching. |
| `--read-only` | Open a local database in read-only mode. |
| `--write` | Open a local database in read-write mode. This is the default, so the option is redundant. |
| `--create` | Explicitly create a new database, without overwriting an existing database. Creation requires writable access and cannot be combined with `--read-only`. |
| `--keep-alive` | Keep the executable and its listeners running after the last browser tab disconnects. |
| `--ui-format FILE` | Select a specific visualisation configuration file for loading and saving. |

Local databases must not be created implicitly when an existing path was expected. Missing files, incompatible access modes and unavailable
database locks must be reported as errors.

Read-only access to a local database does not prevent in-memory visualisation changes or writing a separate sidecar file. Persisting styles
inside the database or modifying graph data and schema requires writable database access.

For remote connections, the server's authentication and authorisation determine the actual database permissions. The UI must not represent
client-side read-only restrictions as server-enforced protection. The precise handling of read-only options for remote connections is
subject to the selected transport capabilities.

### 4.2 Browser launching and remote use

On startup, RelateViz prints the UI URL and the addresses of any additional listeners. It attempts to launch a browser using `$BROWSER` when
set, otherwise falling back to the usual platform-specific browser launcher.

The CLI should work naturally from a VS Code Remote SSH terminal. Where VS Code provides `$BROWSER` and automatic port forwarding, RelateViz
should require no application-specific extension or manual forwarding of additional database ports for normal single-port operation.

Failure to launch a browser must not prevent use of the printed URL. Manual browser opening and explicit SSH port forwarding remain
supported.

### 4.3 Process lifecycle

RelateViz normally runs attached to the invoking terminal. The web application maintains a heartbeat or equivalent connection indicating
that a browser tab remains active.

The executable remains running while at least one application tab is connected. It terminates after the final tab disconnects, subject to a
suitable grace period for initial connection, refreshes and temporary interruptions. The lifecycle mechanism should account for background
browser tabs and remote connections.

`--keep-alive` disables automatic termination when the final tab closes. This applies to the entire executable, including any additional
database listeners. Additional listeners do not otherwise change the default lifecycle behaviour.

Terminating the executable, including via Ctrl+C, should close hosted database connections and release resources. Remaining browser tabs
should detect loss of the native session and display a disconnected state rather than continuing to present the database as available. A
direct remote connection may still be technically reachable, but the UI should indicate that its native host has disconnected.

### 4.4 Connection security

Native listeners bind to loopback by default. Broader network exposure requires explicit configuration. Hosted database access and native
filesystem operations must have appropriate session and request protections; loopback binding alone is not sufficient to protect a
browser-accessible service.

For direct connections, the browser sends database credentials and queries to the selected database server. RelateViz does not require
an externally operated backend, user accounts or cloud services.

## 5. Visualisation configuration

Visualisation configuration is separate from graph data and can be used with both read-only and writable databases. RelateViz defines a
versioned JSON representation for its presentation settings; the precise format will be designed as part of V4.

### 5.1 Persistence mechanisms

The supported mechanisms are:

- **In memory:** Changes apply to the current application session without requiring filesystem or database writes.
- **JSON sidecar:** A configuration file independent of the database. Sidecars can be automatically discovered, explicitly selected,
  imported, exported and shared.
- **Embedded ontology metadata:** Store RelateViz presentation settings in a namespaced ontology extension, subject to Phase 0 verifying
  that Relate preserves and supports the metadata reliably.

Visualisation settings must not require adding application-specific nodes or relationships to the user's graph. Saving presentation metadata
must not implicitly alter or apply the enforced schema.

### 5.2 Sidecar discovery and selection

When opening a local database, RelateViz automatically looks for a sidecar adjacent to the database. The proposed naming convention is
`<database-name>.relateviz.json`, preserving the existing filename or directory name.

For example:

```text
mydb.rl
mydb.rl.relateviz.json
```

The same approach applies to directory-based databases using a sibling configuration file.

`--ui-format FILE` explicitly selects a configuration file. It takes precedence over automatically discovered sidecars and can be used with
either a local or remote database. This allows multiple presentation configurations for the same database without modifying its contents.

The standalone static application supports JSON import and export without requiring the native executable. Native automatic sidecar access
is available when RelateViz has the appropriate local filesystem context.

### 5.3 Loading and saving

An explicitly selected configuration takes precedence. If none is selected, an existing automatically discovered sidecar or embedded
RelateViz configuration may be loaded. Where both exist, the sidecar takes precedence and the active source should be apparent to the user.
Built-in defaults apply when no configuration is available.

An existing configuration should be updated in its active persistence location by default. In particular, if the user has not selected a
sidecar and is using a configuration already stored in the ontology, subsequent changes should use that ontology configuration rather than
silently creating a sidecar.

When the user first modifies the visualisation and there is no existing writable configuration destination, RelateViz asks whether to save
the settings to a sidecar, store them in the ontology, or keep them in memory. It should only offer destinations available in the current
operating mode and access permissions.

If the active configuration is embedded in a read-only database, RelateViz should offer a sidecar or in-memory changes rather than attempt
to modify the database. Users may explicitly select an alternative persistence destination.

## 6. Phase 0 — Validation requirements

Phase 0 establishes the interfaces and architectural capabilities required through V5. Its purpose is to verify RelateViz's integration with
Relate and to identify any limitations affecting product scope.

Documented Relate behaviour is taken as the starting point. The project is not responsible for comprehensively retesting the database
engine, benchmarking it or testing historical database format compatibility. Where a documented capability behaves unexpectedly, the
discrepancy should be recorded and investigated rather than automatically designing a workaround.

Validation should use a small representative graph, simple executable experiments and a disposable browser interface. Detailed test cases,
fixtures, commands and expected results belong in `PHASE0.md`, not this specification.

### 6.1 Native hosting and storage

- **Independent native build:** Compile a standalone executable using the Relate library and its relevant server components.
- **Local database access:** Open existing single-file, directory-based and temporary in-memory databases, with appropriate read-only,
  writable and creation modes.
- **In-process server hosting:** Start Relate HTTP and Bolt listeners against an embedded database without launching another executable.
- **Shared database instance:** Expose multiple enabled listeners against the same database instance.
- **Storage lifecycle:** Surface useful missing-file, access and locking errors, and release database resources on termination.
- **Asset bundling:** Serve the web application and its dependencies from the standalone executable.

### 6.2 Browser connectivity and transport

- **Direct HTTP connectivity:** Use the standard HTTP Query API from the browser, including authentication, parameterised queries, typed
  results and transactions.
- **Direct Bolt connectivity:** Use the existing browser-compatible driver and confirm equivalent application-relevant capabilities.
- **Transport equivalence:** Establish how results, identifiers, parameter values, transactions and errors differ between HTTP and Bolt, and
  whether those differences can be contained in small transport-specific implementations.
- **Single-port hosting:** Serve the web application and embedded database communication through one externally accessible HTTP listener.
- **Remote proxy feasibility:** Phase 0 explored forwarding HTTP and Bolt connections to remote servers through the UI listener.
  This is an [unscheduled feature](WISHLIST.md#later-or-optional-ideas--unscheduled).
- **Connection setup:** Verify automatic connection to an embedded database and direct browser connections from the connection screen.
- **Independent frontend:** Confirm that the static application can perform direct database operations without the native executable.
- **Connection diagnostics:** Expose authentication failures, unreachable servers, database errors and unsupported operations in usable
  forms.

### 6.3 CLI and browser lifecycle

- **Browser launching:** Honour `$BROWSER` and provide appropriate platform fallback behaviour.
- **Remote development:** Validate VS Code Remote SSH browser launching and automatic port forwarding, including operation when the local
  forwarded port differs from the original port.
- **Tab lifecycle:** Track active application tabs, tolerate refreshes and temporary disconnections, terminate after the last tab closes,
  and honour `--keep-alive`.
- **Process termination:** Detect loss of the native application session in the browser and confirm that shutdown releases hosted database
  resources.

### 6.4 Schema and metadata discovery

- **Labels and types:** Retrieve node labels, relationship types and property keys without prior schema knowledge.
- **Property discovery:** Retrieve observed node and relationship property names, types and available information about property presence.
- **Observed graph structure:** Retrieve observed node and relationship type combinations and their endpoint structure in a form suitable
  for visualisation.
- **Declared graph type:** Retrieve the enforced graph type, including its graph representation where available, independently of observed
  data.
- **Database metadata:** Retrieve indexes, constraints and the stored ontology, including the distinction between absent and present
  definitions.
- **Entity counts:** Obtain node and relationship counts grouped by relevant types or labels.

### 6.5 Graph representation and rendering

- **Graph values:** Retrieve nodes, relationships and paths from query results with their identifiers, labels, types, endpoints and
  properties.
- **Entity identity:** Establish how returned identities map to subsequent entity lookups, and normalise transport-specific representations
  without confusing distinct entities.
- **Typed values:** Preserve application-relevant property types, including large integers, temporal values and spatial values, through
  query and editing interfaces.
- **Graph structures:** Represent multiple labels, isolated nodes, self-loops, parallel relationships, differing relationship directions and
  disconnected components.
- **Virtual graph entities:** Distinguish schema visualisation entities from persistent graph entities so that schema inspection cannot be
  confused with data editing.
- **Minimal visualiser:** Render actual query results as a small interactive physics-driven graph. This is a proof of integration, not the
  production V2 renderer.

### 6.6 Graph editing

- **Entity creation and deletion:** Create and delete nodes and relationships through the selected database interfaces, addressing existing
  entities by reliable identifiers.
- **Entity modification:** Add, change and remove properties and node labels, including parameterisation or safe handling of user-selected
  labels and relationship types.
- **Relationship changes:** Determine how relationship type or endpoint changes can be represented through transactional replacement.
- **Transactions:** Commit and roll back multi-operation edits, preserving consistent application-visible results.
- **Permissions and constraints:** Detect read-only access and constraint violations and obtain errors suitable for presentation to users.
- **Persistence:** Confirm that changes performed through the application interfaces are retained after closing and reopening a local
  database.

### 6.7 Visualisation configuration

- **Native sidecars:** Read and write adjacent and explicitly selected JSON configuration files without requiring database writes.
- **Browser-only configuration:** Import and export JSON and retain configuration in memory independently of the native executable.
- **Ontology metadata:** Store and retrieve namespaced custom visualisation extensions, preserving nested values and unrelated existing
  metadata.
- **Metadata lifecycle:** Establish that embedded presentation metadata persists across reopen and relevant ontology operations.
- **Metadata independence:** Determine whether presentation metadata can be updated without altering the enforced graph type, and whether a
  metadata-only ontology is supported.

### 6.8 Ontology and schema editing

- **Ontology management:** Retrieve, create, update and remove stored ontology documents through the selected database interfaces.
- **Graph type management:** Retrieve and modify enforced node and relationship type definitions, including properties and applicable
  constraints.
- **Indexes and constraints:** Create and remove indexes and constraints through the application interfaces.
- **Validation and application:** Establish how an ontology is validated and applied to existing data, what errors are available, and how
  failed application affects the previous enforced schema.
- **Non-destructive validation:** Determine whether proposed ontology or schema changes can be validated without applying them.
- **Independent schema state:** Establish how stored ontology documents and enforced graph types interact when changed or removed
  independently, including any effects on indexes and constraints.

## 7. Phase 0 exit criteria

Phase 0 is complete when the project has a working minimal end-to-end prototype, recorded validation results and a justified architecture
for V2. It does not require implementation of every planned feature or successful results from every optional experiment.

The primary continuation criteria are the ability to distribute and run the native application, open a local Relate database, communicate
with it from a browser through at least one practical interface, retrieve and interpret graph entities, discover sufficient database
structure for exploration, and render a minimal interactive graph. An inability to achieve these outcomes requires reassessing the
architecture or the viability of the project before production V2 development.

Single-port hosting is a significant product requirement. If upstream integration prevents it, an alternative architecture or an explicitly
accepted reduction in remote-development convenience must be identified before proceeding. Failure of single-port Bolt proxying alone does
not prevent single-port HTTP hosting.

Failure of one network transport does not prevent the project from continuing with another. Additional listeners and independent static hosting
may be limited where their requirements cannot be met without disproportionate implementation effort. The
resulting limitations must be documented.

If graph mutations or reliable entity addressing are unavailable over the supported interfaces, V3 graph editing must be reduced or
deferred. Database-backed V4 styling and V5 editing operations may also be affected by the absence of writable interfaces; browser-side
visualisation and sidecar styling remain viable independently.

If ontology extensions cannot reliably persist presentation settings, V4 can proceed using sidecars and in-memory configurations. If
ontology management, graph type modification or enforcement operations are unavailable, V5 must be limited to the supported editing
capabilities or deferred. The absence of a non-destructive validation interface does not by itself prevent V5, provided destructive
operations are clearly identified and users can take appropriate precautions.

Unresolved findings must be classified as architectural blockers, feature limitations or deferrable work. The project should make an
explicit continuation decision based on these findings, rather than assuming every failed test requires a workaround.

## 8. Overall project plan

1. **Establish the project:** Maintain this specification, adopt Apache-2.0 licensing and define the detailed Phase 0 experiments in
   `PHASE0.md`.
2. **Execute Phase 0:** Build the minimal native and browser prototypes, validate the database interfaces, record results and resolve the
   initial transport and hosting architecture. Reuse the existing Relate Playground only if it simplifies an experiment; adapting it into a
   production UI is not a prerequisite.
3. **Develop V2:** Implement the production graph explorer and physics-driven visualiser, including graph discovery, query execution, data
   inspection and schema and ontology exploration. Retain the minimal native wrapper and selected transport approach established in Phase 0.
   V2 follows the stages listed under [V2 — Graph explorer](#v2--graph-explorer).
4. **Develop V3:** Add graph mutation capabilities and appropriate transaction, permission and error handling.
5. **Develop V4:** Add customisable visualisation rules, an interactive styling interface and supported persistence mechanisms.
6. **Develop V5:** Add visual ontology and enforced schema editing, including explicit handling of validation and potentially destructive
   changes.

Development should favour straightforward implementations, existing libraries and small verifiable changes over speculative frameworks.
Components may be refactored or replaced when actual requirements warrant it. Phase 0 must not become an attempt to build the production
application in advance.

`PHASE0.md` contains the detailed feasibility and integration test plan. Validation results and decisions should be recorded separately so
the main project specification remains focused on product intent. A separate `FEATURES.md` may be used to maintain the detailed feature
inventory and version-level requirements.

## 9. Scope and non-goals

- RelateViz is not a replacement for the Relate database engine or a general database server implementation.
- The project does not target arbitrary graph database vendors or guarantee Neo4j compatibility.
- Phase 0 does not include production UI development, performance benchmarks, large-graph optimisation or systematic historical database
  format compatibility testing.
- The application does not embed database contents in generated HTML. Local databases remain native database stores accessed through the
  running application.
- Undo and redo, automated backup and restore, and advanced schema migration workflows are not initial requirements.
- No particular frontend framework or graph rendering library is mandated before feasibility and implementation needs are understood.

Potentially destructive graph and schema operations should be identified clearly. Users may be advised to make a backup before proceeding.
For a closed single-file Relate database, a filesystem copy is the intended simple backup workflow; directory stores require an appropriate
complete-store backup. RelateViz does not initially need to automate this process or promise recovery from a failed destructive operation.
