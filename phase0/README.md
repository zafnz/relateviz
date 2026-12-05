# RelateViz Phase 0 prototype

Disposable feasibility prototype. See [PHASE0.md](PHASE0.md) for the plan and
[RESULTS.md](RESULTS.md) for outcomes.

## Reference CLI

Fixture creation and the reference server use the Relate CLI release named in
[PHASE0.md section 3.2](PHASE0.md#32-store-variants), placed at
`bin/linux/relate` in the main checkout or set with `RELATE=/path/to/relate`.

## Fixtures

```sh
scripts/make-fixtures.sh
```

This recreates `phase0-work/` (gitignored) with `reference.rl` and
`reference-dir/` from `fixtures/graph.cypher`. Copy a store before running
anything that writes to it.

## Build and run

```sh
(cd web && npm ci)   # fetches the pinned Bolt driver and copies it to web/vendor/
cargo build
```

The binary is written to `$CARGO_TARGET_DIR/debug/relateviz` and contains the
test page, so it runs from any directory.

```sh
relateviz phase0-work/copy.rl --ui 8080   # open an existing store read-write
relateviz phase0-work/copy.rl --read-only
relateviz :memory:
relateviz phase0-work/new.rl --create
relateviz phase0-work/copy.rl --ui 8080 --http 9090 --bolt 7688   # extra standard listeners
relateviz                                  # no database: connection form only
```

Open the printed `RelateViz UI` URL. The page talks to the database through
that same origin over HTTP or Bolt; choose the transport on the page. Database
credentials default to the disposable `phase0` / `phase0-test-only` and can be
changed with `--auth USER:PASS`. Remote URLs are not implemented yet.

## Direct connection from a static page

Serve `web/` with any static server and pass the database endpoints in the
query string, for example
`http://127.0.0.1:8000/?http=http://127.0.0.1:7474&bolt=bolt://127.0.0.1:7687`.
Start the reference server with:

```sh
RELATE_PREVIEW=ontology relate serve --database phase0-work/serve-ref.rl \
  --http 7474 --bolt 7687 --auth phase0:phase0-test-only
```

## Browser checks

The **Run transport checks** button runs a scalar query, a graph query and a
write with clean-up through the selected transport and shows the results.
