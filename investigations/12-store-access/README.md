# Issue #12: local store access modes and side effects of opening

Experiment for [issue #12](https://github.com/zafnz/relateviz/issues/12),
which checks [ADR-0004](../../docs/adr/0004-local-database-access.md)
against upstream Relate's open modes (Relate ADR-0136, ADR-0137, ADR-0480,
ADR-0500, ADR-0742) and the changes an open makes to a store on disk
(Relate ADR-0127, ADR-0623, ADR-0719, ADR-0738).

Tested against Relate `main` at `682272563ce1a125d546cf79f102530ffff7ea70`
(workspace version 1.5.1, not yet tagged) on Linux. Relate v1.5.0 is used
only to write stores a current user already has. The Bolt checks use
neo4j-driver 5.28.3 in Node. Every store is a disposable copy in the
scratch directory.

## What it does

`src/main.rs` (`store-access`) opens one store the way the Phase 0
prototype does (`investigations/phase0/src/embed.rs`: `Database::open_with` with an
`OpenMode`, one process-wide connection cap, basic auth) in `writable`,
`read-only`, `follow` or `ephemeral` mode, then serves it with the upstream
HTTP Query API and Bolt servers on loopback. With `--no-serve` it opens the
store, prints the outcome and drops it, so the caller can compare the files
before and after.

`scripts/run-checks.js` runs these scenarios and writes
`evidence/results.json`:

| Scenario | Result key | What it checks |
| --- | --- | --- |
| `concurrency` | `concurrency` | Directory store and `.rl`: a read-only open beside `relate serve` writing, a writable open beside it, the writer starting while a read-only holder exists, a writable open beside `relate serve --read-only`, two read-only holders. |
| `freshness` | `freshness`, `bundleWithoutWriter` | Read-only, follow and ephemeral beside a writer: what the embedded servers return after the writer commits, and what each mode holds on a `.rl` with no writer. |
| `access-mode` | `accessMode` | The per-request READ mode on a writable store: Bolt READ sessions (auto-commit and explicit), HTTP transactions with `accessMode: "READ"`, and HTTP auto-commit with the same field. |
| `open-effects` | `openEffects`, `yamlImportedSurface` | File listings (size, hash, first bytes) before and after each open of: stores written by Relate v1.5.0, upstream's golden stores (legacy markers, legacy sidecar directory, older WAL and snapshot formats), a `.rl` with a `relate.yaml` beside it, and stores the pinned release wrote. |
| `cross-version` | `crossVersion` | A Relate v1.5.0 `relate serve` writing, with the pinned release opening the same directory store read-only, follow or writable. |

## Running

From this directory:

```sh
cargo build && npm ci
RELATE_MAIN=/path/to/relate-at-pinned-revision \
RELATE_150=/path/to/relate-v1.5.0 \
RELATE_SRC=/path/to/relate-checkout-at-pinned-revision \
  timeout 900 node scripts/run-checks.js [scenario ...]
```

`RELATE_SRC` supplies the golden stores in `testdata/stores`. Scratch
stores go to `investigations/phase0/phase0-work/issue-12/` (gitignored, wiped per case;
`WORK` overrides it). `relate serve` uses ports 7491 and 7692. The whole run
takes under 30 seconds.

## Findings

Recorded in `evidence/results.json`.

- **Read-only beside a writer, directory store:** works. The read-only open
  serves a snapshot from the moment it opened. A writer's later commits are
  not visible over either transport, and writes through either transport
  fail with `42N18` / `WriteOnReadOnlyAccessDatabase`. A writable open
  beside read-only holders also works, so a directory store refuses only a
  second writer (`storage locked: …/.relate.writer`). This also holds with a
  Relate v1.5.0 writer.
- **`.rl` bundle:** any holder excludes a writer, and a writer excludes
  every other open. Read-only opens may share a bundle.
- **Follow (`--read-only=live` upstream):** works on directory stores with
  the embedded servers. A writer's commit was visible about 60 ms later over
  HTTP and Bolt, also across a writer restart and its shutdown checkpoint,
  and with a v1.5.0 writer. Refused on `.rl` (`live freshness (WAL follow)
  is only supported for native directory databases`), as documented.
- **Ephemeral:** serves a frozen snapshot like read-only and holds nothing
  afterwards. A writer can open the store, or the store can be deleted,
  while it serves. Loading still takes the bundle lock, so it cannot load a
  `.rl` that a writer holds.
- **Per-request READ mode:** refuses writes and schema changes on Bolt READ
  sessions (`Neo.ClientError.Statement.AccessMode`) and HTTP transactions
  with `accessMode: "READ"` (400, `42000`). HTTP auto-commit ignores the
  field and the write commits, as Relate's HTTP specification says.
- **Read-only, ephemeral and follow opens change nothing on disk** in every
  case tested.
- **A writable open of a store written by Relate v1.5.0 rewrites it in the
  current format, even with no query run.** The snapshot `format_version` goes
  from 5 to 7 (directory and `.rl`). Afterwards Relate v1.5.0 refuses the
  store: `unsupported snapshot version 7`. This is documented upstream:
  migrate-on-open is forward-only (Relate ADR-0127), and the format bump
  comes from Relate ADR-0735 and ADR-0747. A store the pinned release
  already wrote is not changed by opening it.
- **Legacy markers and sidecar directory** (upstream golden stores written by
  CypherLite v0.8.0 and v0.16.0): read-only and ephemeral opens refuse with
  `the store still carries the legacy .cypherlite.lock/.cypherlite.writer
  markers …; open it writable once to adopt …`. A writable open renames the
  markers and `.cypherlite/` to `.relate*`, rotates the WAL to `MDBWAL03` and
  writes the current snapshot format. Read-only opens work afterwards.
- **`relate.yaml` beside a `.rl`:** read-only and ephemeral opens ignore it
  and leave it in place. A writable open copies it into the bundle and
  renames it to `relate.loaded.yaml`. The bundle keeps that configuration
  from then on: the ontology procedures appeared, and a later read-only open
  still has them.
