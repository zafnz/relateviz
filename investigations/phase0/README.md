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
(cd web && npm ci)   # fetches the pinned driver and d3 builds into web/vendor/
cargo build
```

The binary is written to `$CARGO_TARGET_DIR/debug/relateviz-phase0` and contains the
test page, so it runs from any directory.

```sh
relateviz-phase0 phase0-work/copy.rl --ui 8080        # existing store, read-write
relateviz-phase0 phase0-work/copy-dir/                # directory store
relateviz-phase0 phase0-work/copy.rl --read-only
relateviz-phase0 :memory:
relateviz-phase0 phase0-work/new.rl --create          # fails if the path exists
relateviz-phase0 phase0-work/copy.rl --preview ontology
relateviz-phase0 phase0-work/copy.rl --ui-format styles.json
relateviz-phase0 phase0-work/copy.rl --ui 8080 --http 9090 --bolt 7688   # extra standard listeners
relateviz-phase0 http://127.0.0.1:7474/               # proxy a remote HTTP Query API
relateviz-phase0 bolt://127.0.0.1:7687                # proxy a remote Bolt server
relateviz-phase0                               # no database: connection form only
```

relateviz prints `RelateViz UI: http://127.0.0.1:<port>/#token=…` and opens
it with `$BROWSER` or the platform launcher (`--no-browser` to skip). The
token in the fragment is the session; the page keeps it for that origin, so
reloads and new tabs work. Reopen the printed URL in another browser.

For a local store the page receives generated database credentials from the
session. `--auth USER:PASS` sets them instead; with `--http` or `--bolt` and
no `--auth`, the generated credentials are printed for other clients. For a
remote target, enter that server's credentials on the page.

The process exits 15 s after the last tab closes, or 120 s after starting if
no tab connects. `--grace` and `--startup-grace` change these;
`--keep-alive` disables both. `relateviz --help` lists every option.

The adjacent visualisation configuration is `<store>.relateviz.json`; it is
only created when saved from the page.

## Direct connection from a static page

Serve the `phase0/` directory with any static server and open `web/`,
passing the database endpoints in the query string, for example
`http://127.0.0.1:8000/web/?http=http://127.0.0.1:7474&bolt=bolt://127.0.0.1:7687`.
Start the reference server with:

```sh
RELATE_PREVIEW=ontology relate serve --database phase0-work/serve-ref.rl \
  --http 7474 --bolt 7687 --auth phase0:phase0-test-only
```

## Integration checks

`scripts/browser-checks.js` starts reference servers and relateviz against
fresh copies of the fixture stores, drives the page in headless Chromium and
writes `evidence/<scenario>.json` (not committed). It needs Playwright with Chromium, which
is not a project dependency:

```sh
npm install --prefix /some/dir playwright && npx --prefix /some/dir playwright install chromium
cargo build && scripts/make-fixtures.sh
NODE_PATH=/some/dir/node_modules timeout 1200 node scripts/browser-checks.js [scenario ...]
```

Scenarios: `direct`, `embedded`, `persistence`, `ontology`, `remote`, `graph`,
`security`, `lifecycle`, `sidecar`, `standalone`, `cli`, `listeners`,
`launch`; all of them by default. They use local ports 7474–7476,
7687–7689, 8000–8002, 8090–8094, 9090, 1010 and 18092. A failure that
matches documented Relate behaviour is reported as `LIMIT`.

The page's buttons run the same suites by hand against whatever it is
connected to. The writing suites need a disposable store.

## Manual checks

L02 needs a real VS Code Remote SSH session: in the remote terminal, run
`relateviz phase0-work/copy.rl --ui 8080`, check that the browser opens
locally through VS Code's forwarded port (also with the local port occupied
so VS Code remaps it), and run a query. Repeat through
`ssh -L 18080:127.0.0.1:8080 remote-host`, opening the printed URL with the
port changed to 18080 locally.
