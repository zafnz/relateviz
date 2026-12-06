# Issue #16: schema sources and identity for V2 exploration

Disposable experiment for
[issue #16](https://github.com/zafnz/relateviz/issues/16). It checks, on
Relate `main` at `682272563ce1a125d546cf79f102530ffff7ea70` (version
1.5.1, not yet tagged when this ran) and neo4j-driver 5.28.3:

- how ontology support is enabled per database and how a client detects
  it (`dbms.listCapabilities()`, `SHOW PROCEDURES`);
- the Phase 0 discovery queries D01–D13 with
  `db.schema.visualization(false)`, and which schema source each result
  belongs to;
- virtual entity IDs, element ID spelling, ID reuse, and what `SET`,
  `REMOVE` and `DELETE` do to virtual entities (Phase 0 G04);
- `SHOW DATABASES` and queries against `system_ontologies`;
- what opening a Markdown vault store involves.

Every check runs on HTTP (typed Query API) and Bolt, against `relate serve`
(direct) and against `src/main.rs`, an embedded host that opens the store
the way the Phase 0 prototype does and serves it on loopback listeners.
All stores are created in a scratch directory and are disposable.

## Run

```sh
npm ci
cargo build
RELATE=/path/to/relate timeout 1200 node scripts/run-checks.js /tmp/issue16-work
RELATE=/path/to/relate scripts/vault-key-repro.sh /tmp/issue16-work
```

`RELATE` is a Relate CLI built from the same revision. The checks use
ports 17474 and 17687.

## Evidence

- `evidence/results.json`: every result, per path and transport. Scratch
  paths are replaced by `WORKDIR`.
- `evidence/vault-key-repro.txt`: output of `scripts/vault-key-repro.sh`.

## Findings

**Ontology availability.** With the `ontology` preview off,
`dbms.listCapabilities()` returns four rows and `SHOW PROCEDURES` lists no
`db.ontology.*` procedure; `db.ontology.get` fails with the preview error
(HTTP 400 `42000`, Bolt `Neo.ClientError.Statement.SemanticError`). With
it on, an `ontology.supported.version` row (value `1.1.0`) appears and the
four procedures are listed. The same holds for each way of enabling it:
`RELATE_PREVIEW=ontology`, a `relate.yaml` at the store root with
`preview: [ontology]`, and the opening program's option (`relate serve
--preview ontology`, `OpenOptions::preview` in the embedded host). Direct
and embedded, HTTP and Bolt agree.

**system_ontologies.** Off: `SHOW DATABASES` lists `neo4j` and `system`;
any use of `system_ontologies` fails as an unknown database (`42N00`, Bolt
`DatabaseNotFound`). On: `SHOW DATABASES` also lists `system_ontologies`,
and every query there fails with "This database is not queryable. Use the
db.ontology.* procedures on the user database" (HTTP 400 `42000`, Bolt
`SemanticError`). Discovery on the user database is unaffected.

**Discovery.** D01–D13 return the same results on all four paths. Source
of each item:

| Check | Returns | Source |
| --- | --- | --- |
| D01–D03 | labels, types and property keys present in the data | observed; a label, type or key only named by an index or constraint, or whose data was deleted, is not listed |
| D04, D05 | property names, types and `mandatory` per label set or type | observed (`mandatory` is observed presence) |
| D06 `db.schema.visualization(false)` | one virtual node per label in the data, one virtual relationship per observed label/type/label combination | observed; each virtual node's `indexes` and `constraints` are enforced schema |
| D07, D08 | current graph type | enforced |
| D09, D10 | indexes and constraints | enforced |
| D11 | stored document, `null`, or the preview error | stored ontology |
| D12, D13 | counts per label set and per endpoint label sets | observed |

`db.schema.visualization()` with no argument (or `true`) adds the cross
product of each type's start and end labels: with
`(:Person)-[:KNOWS]->(:Person)` and `(:Robot)-[:KNOWS]->(:Dog)` it also
reports Person→Dog and Robot→Person. `false` reports only the observed
two. Both expand a multi-labelled endpoint over each of its labels; exact
label sets come from D13. A relationship index, and an index on a label
with no data, appear on no virtual node; only `SHOW INDEXES` and `SHOW
CONSTRAINTS` list them. Storing an ontology without applying it changes
only D11.

**Identity.** Virtual nodes and relationships have negative numeric IDs
(`id()` and Bolt `identity` −1, −2, …) and element IDs such as
`4:rl-id:n-1` and `5:rl-id:r-4`. Each schema query numbers its own virtual
entities from −1, so `4:rl-id:n-1` is the Component label node in
`db.schema.visualization(false)` and the first `NodeLabel` node in
`SHOW CURRENT GRAPH TYPE AS GRAPH`. Looking virtual element IDs up finds
nothing. On a disposable store, `SET` and `REMOVE` of properties and
`DELETE`/`DETACH DELETE` of virtual entities succeed, return rows and
change nothing; `SET n:Probe` on a virtual node fails with "Unable to load
NODE" (HTTP 400 `42000`). Stored entities use plain decimal element IDs
(`4:rl-id:n7`); the length-prefixed form proposed by Relate ADR-0698
(`4:rl-id:na7`) does not resolve, so that change has not landed. A
deleted node's numeric ID was not reused, also after a reopen.

**Markdown vault stores.** A folder of notes opens only with the markdown
codec option on its first open; without it the open fails with "ambiguous
legacy storage role … explicit offline migration required", and a
read-only first open fails because no database exists yet. The first
writable open adds `.relate/`, `.relate.lock` and `.relate.writer` to the
folder. After that the folder opens like any directory store. A vault with
a committed `ontology.json` enforces it: a write without the declared key
is refused, and `db.ontology.set` and `db.ontology.drop` fail with
`CommittedOntologyImmutable` on both transports.

Notes are written only at a checkpoint. The embedded host exits without
one, so writes made through it reach the notes only when another program
next opens and checkpoints the vault.

Without a committed ontology, Relate's Obsidian vault guide says a write
that leaves a node without its label's key is refused. At this revision
the write commits, and every later open fails its final checkpoint
("node 2 of label Book has no 'name' property …") until the node is
removed (`evidence/vault-key-repro.txt`). This differs from the
documentation and has not been reported upstream.
