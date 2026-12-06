# RelateViz — Feature Wishlist

An inventory of features and ideas discussed during project planning, grouped by likely development version. Version assignments are provisional; inclusion does not imply a commitment to implement a feature. `PROJECT.md` defines the project scope and `PHASE0.md` defines the feasibility experiments.

If wish becomes a feature issue, link it. Mark complete if implemented, and add PR number that implements it if known. ~~Strikethrough~~ if abandoned. 

Each item should be one line and less than 3 sentences. If the wish needs more explanation then it should be an issue ticket instead.

## Phase 0 — Feasibility and disposable prototype

- [ ] **Minimal standalone prototype:** Compile a native executable that opens a Relate database, serves a small browser application, executes Cypher and displays actual query results.
- [ ] **Minimal graph rendering:** Display a small graph returned by a query using an existing physics simulation and simple rendering, sufficient to demonstrate end-to-end integration before building the production visualiser.
- [ ] **Playground reuse:** Reuse the existing Relate Playground frontend or its components if doing so saves effort and its licence permits it; a separate production V1 release is not required.
- [ ] **Transport equivalence:** Exercise the same database operations through HTTP and Bolt and establish whether their differences can be contained without duplicating application logic.
- [ ] **Reusable integration examples:** Retain small executable examples of graph discovery, graph values, transactions, mutations, configuration storage and ontology operations for use during later development.

## V2 — Distribution, CLI and connectivity

- [ ] **Standalone executable:** Distribute RelateViz as a single native binary with bundled frontend assets, without requiring a separately installed Relate executable, Node.js runtime or application server.
- [ ] **Thin native wrapper:** Use Rust where it simplifies embedding Relate and its existing server components, keeping most application logic in JavaScript or TypeScript.
- [ ] **Cross-platform binaries:** Provide native builds for Linux, macOS and Windows, including ARM64 and AMD64 where supported.
- [ ] **Offline operation:** Bundle JavaScript, CSS, fonts, icons and other necessary frontend assets so local database exploration does not require an internet connection or CDN.
- [ ] **No-argument launch:** Running `relateviz` starts the web UI without opening a database and presents a connection screen.
- [ ] **Local file launch:** Running `relateviz mydb.rl` opens the existing native database and automatically connects the browser to it.
- [ ] **Directory database support:** Open and explore directory-based Relate databases using the same CLI and interface as single-file databases.
- [ ] **In-memory database support:** Allow `relateviz :memory:` to launch an empty temporary database for experimentation.
- [ ] **Explicit database creation:** Support `--create` to create a new database intentionally; do not create a database merely because the supplied path does not exist, and do not overwrite an existing database.
- [ ] **Read-write by default:** Open existing local databases in read-write mode, allowing Cypher mutations and later graphical edits; retain `--read-only` for explicitly protected access.
- [ ] **Database open diagnostics:** Report missing files, inaccessible stores, incompatible access modes and database lock contention clearly rather than opening an empty graph or showing a generic connection failure.
- [ ] **Embedded server hosting:** Start Relate's network server components inside the RelateViz process, without spawning `relate serve` as a child process.
- [ ] **Single-port hosting:** Serve the web application, embedded database requests, lifecycle endpoints and later configuration operations through one externally accessible HTTP port where practical.
- [ ] **Configurable UI port:** Allocate an available port automatically unless the user supplies `--ui PORT`.
- [ ] **Additional HTTP listener:** Support `--http PORT` to expose a separate standard Relate HTTP Query API endpoint for other database clients.
- [ ] **Additional Bolt listener:** Support `--bolt PORT` to expose a separate standard Bolt endpoint for drivers and other graph tools.
- [ ] **Shared database instance:** Allow the UI and optional HTTP and Bolt listeners to access the same embedded database concurrently.
- [ ] **Connection URL on launch:** Prefill the browser connection screen with the HTTP or Bolt URL supplied on the command line.
- [ ] **Direct browser HTTP connections:** Allow the frontend to connect directly to an existing Relate HTTP server without using the native executable as a database proxy.
- [ ] **Direct browser Bolt connections:** Allow the frontend to connect directly to an existing Relate Bolt server using the browser-compatible Neo4j JavaScript driver.
- [ ] **Connection configuration:** Accept database URLs, protocol selection and authentication details, with useful connection status and protocol-specific diagnostics.
- [ ] **Independent static application:** Allow the same frontend to run from an ordinary development or static web server and connect to remote databases without compiling or launching Rust.
- [ ] **Shared application functionality across transports:** Reuse graph discovery, editing, rendering and ontology functionality across HTTP and Bolt; restrict protocol-specific code to the areas that actually differ.
- [ ] **Incidental Neo4j compatibility:** Permit connections to compatible Neo4j servers without deliberately blocking them; Relate-specific operations may be unavailable and no special Neo4j workarounds are required.
- [ ] **Browser launching:** Respect `$BROWSER` when set, falling back to the normal platform-specific browser launcher.
- [ ] **Printed listener URLs:** Print the UI URL and any additional listener addresses, leaving the application usable if automatic browser launching fails.
- [ ] **Manual browser mode:** Support `--no-browser` to start the application without opening a browser automatically.
- [ ] **VS Code Remote SSH integration:** Work with VS Code's remote `$BROWSER` helper and automatic port forwarding so launching RelateViz on a remote machine opens the UI in the local browser.
- [ ] **Port-remapping support:** Use relative or same-origin database endpoints for single-port hosting so the application continues to work when VS Code assigns a different local forwarded port.
- [ ] **Manual SSH forwarding:** Support ordinary SSH port forwarding as an alternative to VS Code integration, with one forwarded port sufficient for normal single-port operation.
- [ ] **Browser-driven process lifetime:** Run attached to the invoking terminal and use heartbeats or equivalent connection tracking to terminate after the final browser tab closes.
- [ ] **Multiple tabs and temporary disconnections:** Keep the process alive while any application tab remains active, tolerating page refreshes, initial connection delays, background-tab throttling and short interruptions.
- [ ] **Keep-alive mode:** Support `--keep-alive` to retain the native process and its database listeners even after every browser tab closes, allowing RelateViz to serve as a persistent development database host.
- [ ] **Clean termination:** Close hosted database resources and release locks on normal termination or Ctrl+C; remaining tabs should detect the lost native session and display a disconnected state.
- [ ] **Loopback binding and optional exposure:** Bind native listeners to loopback by default and support explicit broader network exposure using `--host ADDRESS`.
- [ ] **Local service protection:** Protect embedded database hosting and native filesystem access using session authentication and request checks.
- [ ] **Private connectivity:** Keep database traffic and credentials between the browser, native host where applicable, and selected database server, without requiring accounts or an externally operated application backend.

## V2 — Database discovery and query tools

- [ ] **Ontology-agnostic exploration:** Open arbitrary Relate databases without requiring predefined domain models, node labels, property names or application-specific configuration.
- [ ] **Database information sidebar:** Automatically discover and display available node labels, relationship types and property keys.
- [ ] **Entity counts:** Display node and relationship counts, including counts grouped by labels, types and relevant relationship endpoint combinations.
- [ ] **Observed node properties:** Discover property names, observed value types, heterogeneous types and whether properties are present on all nodes of a given label or label combination.
- [ ] **Observed relationship properties:** Discover relationship property names, observed types and property presence without requiring a declared ontology.
- [ ] **Observed schema graph:** Visualise existing node-label and relationship-type combinations, including actual source and target label combinations rather than invented connections.
- [ ] **Declared graph type:** Retrieve and visualise the enforced graph type independently of the observed schema, including definitions that have no matching data yet.
- [ ] **Stored ontology viewer:** Retrieve and inspect the stored ontology document, including semantic descriptions, property definitions and other available metadata; distinguish absence of an ontology from an empty observed graph.
- [ ] **Schema source distinction:** Clearly distinguish inferred data structure, the stored semantic ontology and the enforced graph type rather than presenting them as interchangeable representations.
- [ ] **Indexes and constraints:** Inspect existing indexes, uniqueness and other supported constraints, property types and required properties, distinguishing enforced rules from patterns merely observed in data.
- [ ] **Cypher console:** Execute arbitrary Cypher against the connected database, including parameterised queries and writable statements when access permits.
- [ ] **Schema-aware query completion:** Use discovered labels, types and property names to provide contextual autocomplete in the Cypher editor.
- [ ] **Query history:** Retain previously executed queries for inspection and reuse.
- [ ] **Multiple result views:** Present query results as an interactive graph, a table of records or a raw JSON representation as appropriate to the returned values.
- [ ] **Query error reporting:** Display useful server and transport errors, including authentication failures, invalid Cypher and unavailable features.
- [ ] **Query cancellation and limits:** Allow expensive queries to be cancelled where the transport supports it, and provide controls or safeguards against retrieving unnecessarily large result sets.
- [ ] **Typed value preservation:** Retain supported property types, large integer precision, temporal and spatial values, and other graph value types across queries, inspection and later edits.

## V2 — Interactive graph visualiser

- [ ] **Physics-driven layout:** Use a continuously simulated force-directed layout rather than relying solely on static positioning or fixed layout algorithms.
- [ ] **Custom node rendering:** Support custom-rendered node appearances as a fundamental renderer capability, even before the user-facing V4 styling controls are implemented.
- [ ] **Interactive navigation:** Pan, zoom, select and inspect nodes and relationships in the graph canvas.
- [ ] **Draggable and pinnable nodes:** Allow users to move nodes manually and pin them in place while the remaining graph continues to arrange itself.
- [ ] **Stable incremental layout:** Add or remove visible graph elements with smooth transitions, preserving the existing arrangement where practical instead of restarting the entire simulation.
- [ ] **Shared schema and data renderer:** Use the same core visualisation capabilities for data graphs, observed schema graphs and declared ontology or graph-type visualisations where practical.
- [ ] **Type selection:** Select node labels or relationship types and browse matching graph entities without manually writing Cypher.
- [ ] **Schema-to-data navigation:** Select a node or relationship type in the schema view and navigate directly to its actual instances.
- [ ] **Entity search:** Find nodes using their available properties without requiring prior knowledge of their internal identifiers.
- [ ] **Type-aware filters:** Filter data using discovered labels, relationship types and property types.
- [ ] **Relationship visibility:** Hide or show selected relationship types to reduce visual clutter without changing the stored graph.
- [ ] **Neighbour expansion:** Expand selected nodes to retrieve and display adjacent nodes and relationships incrementally.
- [ ] **Neighbour collapse:** Collapse previously expanded graph regions or remove them from the current view without deleting database entities.
- [ ] **Property inspector:** Inspect the identifiers, labels, properties and types of selected nodes and relationships.
- [ ] **Path visualisation:** Extract nodes and relationships from Cypher path results and display them alongside separately returned graph entities.
- [ ] **Consistent entity identity:** Recognise the same entity returned by multiple queries or paths, avoid accidental duplication, and keep relationship endpoints associated with the correct nodes.
- [ ] **Complete graph topology:** Display isolated nodes, disconnected components, nodes with multiple labels, high-degree nodes, self-loops and directed relationships.
- [ ] **Parallel and opposing relationships:** Render multiple edges between the same pair of nodes, including opposite directions, using suitable curves or offsets so they remain distinguishable and selectable.
- [ ] **Virtual schema entities:** Represent schema-generated virtual nodes and relationships without treating them as persistent graph entities that can be edited or deleted.
- [ ] **Progressive exploration:** Allow users to inspect a small result and grow the visible graph as needed, rather than requiring the complete database to be loaded into the browser.

## V3 — Interactive graph editing

- [ ] **Create nodes:** Add nodes graphically with user-selected labels and initial properties.
- [ ] **Create relationships:** Create directed relationships between selected existing nodes, choosing their type and initial properties.
- [ ] **Edit node properties:** Add, change and remove properties on existing nodes, including values of supported non-string types.
- [ ] **Edit relationship properties:** Add, change and remove relationship properties through the graphical inspector.
- [ ] **Edit node labels:** Add and remove labels, including changing or renaming a node's displayed classification through actual data edits when intended.
- [ ] **Rename graph entities:** Change name or caption-source properties directly in the graph editor when the user's intention is to modify the data rather than its presentation.
- [ ] **Delete nodes:** Delete individual nodes, with a separate explicit choice for deleting their attached relationships when required.
- [ ] **Delete relationships:** Remove individual relationships without deleting their endpoint nodes.
- [ ] **Change relationship type:** Change an existing relationship's type while retaining its endpoints and properties, using atomic replacement where necessary.
- [ ] **Change relationship endpoints:** Reconnect a relationship to different nodes while preserving its type and properties where possible.
- [ ] **Safe arbitrary names:** Support user-selected labels, relationship types and property names, including unusual names, without unsafe query interpolation.
- [ ] **Transactional editing:** Commit related changes atomically where supported and roll back failed multi-operation changes without leaving partially applied edits.
- [ ] **Constraint-aware mutation errors:** Surface required-property, type, uniqueness and other constraint violations in a form that helps users correct the attempted edit.
- [ ] **Permission-aware editing:** Disable or reject graph and schema mutations when the connection is read-only or lacks appropriate server permissions; presentation changes remain available.
- [ ] **Synchronised visualisation:** Update the displayed graph after successful edits and keep it consistent after failed or rolled-back operations.
- [ ] **Concurrent editing awareness:** Handle edits from multiple browser tabs and detect when a selected entity has been changed or deleted since it was loaded.
- [ ] **Durable edits:** Persist graph changes to the underlying database rather than modifying only the in-browser representation.
- [ ] **Future undo compatibility:** Keep mutations sufficiently self-contained that undo and redo could be introduced later, without building an undo framework as part of initial V3.

## V4 — Visualisation designer

- [ ] **Per-label node colours:** Assign distinct colours to node types independently of stored graph data.
- [ ] **Per-label node shapes:** Render node types as circles, rectangles, diamonds, cylinders or other available shapes.
- [ ] **Node icons and custom appearances:** Allow types to use icons or richer custom node renderers instead of a uniform geometric shape.
- [ ] **Node sizing:** Configure node dimensions by type, with optional property-driven sizing.
- [ ] **Property-driven node captions:** Select which property supplies the displayed node caption, such as a name, identifier or address, with sensible fallback behaviour when absent.
- [ ] **Caption templates:** Construct captions using literal text and property placeholders instead of being limited to one predefined label field.
- [ ] **Property-driven node colours:** Derive node colours from property values rather than only from labels.
- [ ] **Relationship colours:** Configure edge colours by relationship type.
- [ ] **Relationship line styles:** Display selected relationship types using solid, dashed or dotted lines.
- [ ] **Relationship captions:** Choose whether to display the relationship type, property values, a formatted combination such as `LIVES_IN (Rented)`, or no caption.
- [ ] **Conditional formatting:** Allow nodes and relationships of the same type to have different visual appearances according to their property values or configured conditions.
- [ ] **Multiple-label styling rules:** Define predictable precedence when a node has several labels matching conflicting presentation rules.
- [ ] **Interactive style editor:** Change presentation settings in the UI with immediate visual feedback, without requiring hand-editing of JSON.
- [ ] **Saved positioning:** Consider persisting manually selected node positions or layout metadata where the configuration format and underlying identity model permit it.
- [ ] **Presentation-only editing:** Changing a node's appearance does not change its graph properties, labels, relationships or enforced schema.
- [ ] **Versioned style format:** Define a versioned, portable JSON configuration format for node, relationship and presentation rules.
- [ ] **Built-in and global defaults:** Provide useful default styling, with optional user-wide defaults across databases.
- [ ] **In-memory presentation:** Allow visualisation changes to remain temporary for the current session without creating or modifying any persistent configuration.
- [ ] **First-class JSON sidecars:** Store presentation settings in a separate JSON file independently of database contents, including for writable databases that support ontology storage.
- [ ] **Automatic sidecar discovery:** When a local database is opened, discover an existing adjacent configuration such as `mydb.rl.relateviz.json`; apply the equivalent convention to directory-based databases.
- [ ] **Explicit sidecar selection:** Support `--ui-format FILE` to load and save a chosen configuration instead of automatically discovering one, including when connecting to remote databases.
- [ ] **Alternative presentation profiles:** Maintain multiple style files for the same database, allowing different presentations without changing its graph data.
- [ ] **Configuration import and export:** Load and save portable style JSON from the browser, including when the frontend runs independently of the native executable.
- [ ] **Shareable and version-controlled styles:** Allow sidecars to be distributed alongside databases or tracked separately in version control.
- [ ] **Ontology-backed styles:** Store presentation configuration in namespaced RelateViz ontology extensions where supported, allowing database-specific styles to travel with the database.
- [ ] **Metadata-only ontology storage:** Consider a minimal ontology used for presentation metadata when a database has no semantic ontology, provided it is supported and the user explicitly selects this storage option.
- [ ] **Preservation of unrelated metadata:** Update RelateViz-owned ontology fields without discarding semantic definitions, unknown fields or extensions belonging to other tools.
- [ ] **No implicit schema application:** Saving style metadata must not implicitly apply or change the enforced graph type or introduce database constraints.
- [ ] **No configuration nodes in the graph:** Prefer ontology extensions and sidecars rather than creating application-specific nodes or relationships that would appear in ordinary graph queries.
- [ ] **Persistence source selection:** Use the explicitly selected or existing active configuration; an existing sidecar takes precedence over embedded styling if both are discovered, with the source visible to the user.
- [ ] **Save back to the existing source:** Update an existing active sidecar or ontology configuration by default rather than creating a new configuration in a different location.
- [ ] **Consent before creating configuration:** When no existing configuration is active, prompt the user to choose sidecar storage, ontology storage or in-memory changes before creating persistent presentation metadata.
- [ ] **Read-only database styling:** Allow users to change presentation while a database is read-only, offering sidecar or temporary storage when embedded metadata cannot be written.

## V5 — Ontology and schema editor

- [ ] **Visual ontology editor:** Create and modify semantic node and relationship definitions through a graphical interface rather than requiring direct editing of ontology documents.
- [ ] **Ontology document management:** Retrieve, create, replace and remove stored ontology documents using Relate's supported interfaces.
- [ ] **Semantic metadata editing:** Edit descriptions and other supported semantic metadata associated with node types, relationships and properties.
- [ ] **Node type definitions:** Add, modify and remove declared node types and their associated labels and property definitions.
- [ ] **Relationship type definitions:** Add, modify and remove relationship types, including supported source and target type definitions and relationship properties.
- [ ] **Property definitions:** Specify supported property types, required properties and other declarative rules for nodes and relationships.
- [ ] **Graph type editing:** Inspect and modify the enforced graph type independently of the semantic ontology where supported.
- [ ] **Index management:** Create and remove indexes using the graphical schema interface.
- [ ] **Constraint management:** Create, inspect and remove supported constraints, including uniqueness, property existence and type constraints where available.
- [ ] **Generate ontology from data:** Derive a starting ontology from observed graph labels, relationship types, property types and endpoint combinations, while allowing the user to supply missing semantic intent.
- [ ] **Compare schema representations:** Compare observed data structure, stored ontology and enforced graph type to identify missing definitions, mismatches or unexpected data.
- [ ] **Ontology-to-graph-type conversion:** Show which parts of an ontology can become enforceable graph-type definitions and make unsupported or semantic-only rules distinguishable.
- [ ] **Graph-type-to-ontology conversion:** Generate or update ontology definitions from an existing enforced graph type where practical, identifying information that cannot be reconstructed losslessly.
- [ ] **Explicit ontology application:** Allow users to apply an ontology as an enforced graph type as a separate, intentional operation rather than applying every ontology edit automatically.
- [ ] **Non-destructive validation preview:** Validate proposed definitions and report incompatible existing data before changing the enforced schema where upstream interfaces permit it.
- [ ] **Validation diagnostics:** Present useful information about existing data that violates proposed constraints, ideally including affected entities and multiple violations where available.
- [ ] **Failed-application handling:** Preserve or clearly report the actual enforced schema when applying an ontology fails; make discrepancies between the stored document and active graph type visible.
- [ ] **Independent schema changes:** Handle ontology edits, direct graph-type edits and ontology removal without falsely assuming the other representations are automatically updated or removed.
- [ ] **Preserve existing database definitions:** Identify effects on independently defined indexes and constraints when applying or modifying ontology-derived schemas, avoiding unintended changes where possible.
- [ ] **Accurate enforcement semantics:** Distinguish descriptive ontology definitions, enforced constraints and observed data patterns, including the fact that declared graph types may permit additional labels.
- [ ] **Destructive-change warnings:** Identify operations that may affect data or enforcement and advise users to back up the database first when appropriate.
- [ ] **Simple backup guidance:** Explain how to copy a closed single-file database before destructive changes, with appropriate complete-store guidance for directory-based databases; no initial automated backup system is required.
- [ ] **Style preservation during ontology editing:** Retain embedded RelateViz visualisation settings when changing, applying or otherwise managing ontology documents where supported.

## Later or optional ideas — Unscheduled

- [ ] **Remote database proxy:** Launch RelateViz over SSH and open its forwarded UI URL locally to use a database reachable only from the SSH host, such as a server listening on that host’s `localhost:9000`.
- [ ] **Undo and redo:** Maintain enough previous state to reverse committed graph edits, including restoring deleted nodes and their relationships; account for recreated entities potentially receiving different identifiers.
- [ ] **Atomic schema and data migration:** Coordinate schema changes and the corresponding data transformations transactionally where supported, beyond the basic V5 editing workflow.
- [ ] **Automated backup and restore:** Optionally provide database snapshots or clones before destructive changes and a recovery workflow, rather than relying exclusively on manual filesystem copies.
- [ ] **Large-graph optimisation:** Investigate efficient graph rendering, incremental fetching, startup time, memory usage, result size limits and responsiveness on substantially larger databases after the core application works.
- [ ] **Batched or streamed results:** Use transport-supported incremental result retrieval to improve handling of large queries instead of always buffering the full result in memory.
- [ ] **Markdown vault stores:** Open and initialise Relate Markdown vaults, such as a notes folder, accounting for edits reaching the notes only at a checkpoint and for a committed ontology file that cannot be changed from RelateViz.
- [ ] **Read-only live directory following:** Explore a directory database that is already in use by a writer and optionally follow its changes using Relate's supported follower mode.
- [ ] **AI-assisted Cypher generation:** Supply the discovered schema, ontology and property information to an AI query generator so it can produce Cypher against unfamiliar databases.
- [ ] **Hosted static RelateViz website:** Publish the browser application as a static website that connects directly to appropriately configured Relate servers without routing database traffic or credentials through a RelateViz-operated backend.
- [ ] **Static frontend container:** Distribute the independently usable frontend as a small Docker image served by a conventional static web server such as nginx.
- [ ] **Browser-local WASM backend:** Consider supporting Relate's WebAssembly engine as an additional execution mode for in-memory or browser-local OPFS databases, without requiring a native executable or remote database.
- [ ] **Additional desktop distribution:** A native desktop wrapper such as Wails could provide a conventional application window and file picker if useful later; the CLI-launched browser remains the intended primary interface.
- [ ] **Graph metadata node fallback:** A reserved configuration node was discussed as a possible way to store presentation settings if no suitable ontology metadata mechanism exists; it is not currently preferred because it would pollute ordinary graph queries.

