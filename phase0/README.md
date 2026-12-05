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
cargo build
relateviz <store> <http-port> <bolt-port>
```

The binary is written to `$CARGO_TARGET_DIR/debug/relateviz`. It currently
opens the store read-write and serves HTTP and Bolt on loopback with the
disposable credentials `phase0` / `phase0-test-only`.
