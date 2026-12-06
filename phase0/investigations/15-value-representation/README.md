# Issue #15: value representation on the target Relate release

Disposable experiment for
[issue #15](https://github.com/zafnz/relateviz/issues/15), which checks
[ADR-0010](../../../docs/adr/0010-graph-value-representation.md) against
the Relate revision RelateViz expects to pin. That revision is Relate `main`
at `682272563ce1a125d546cf79f102530ffff7ea70`, whose workspace version is
1.5.1 but which was not tagged when this ran.

## What it tests

`scripts/run-checks.js` implements ADR-0010's shared representation
independently of the Phase 0 prototype. It then runs the same checks over
the HTTP Query API (typed media type) and over Bolt (the pinned
`neo4j-driver`), against two targets: `relate serve` (direct) and the
embedded host in `src/main.rs`, which serves one database through the
upstream HTTP and Bolt servers as the prototype does. Value encoding happens
inside the upstream servers, so the front server and the in-process
hand-off from #10 do not change it.

The checks follow ADR-0010's Verification and the issue's questions:

- integers above 2^53 as results, parameters and stored properties; the
  64-bit limits; 2^63 and -2^63-1 rejected by the shared check
- `BigInt` 1 stored as Integer and `Number` 1 as Float
- `NaN`, `Infinity`, `-Infinity` and `-0` as parameters and stored
  properties, with `1.0 / $v` showing the sign of zero
- every temporal type, three durations (one nanosecond, negative half
  second, mixed) and four points (2D and 3D, Cartesian and WGS-84), as
  literals, typed parameters and stored properties, each with `valueType()`
- UUID, vector and byte array results on both transports
- raw transport behaviour without the shared layer: the typed-dialect
  refusals of Relate ADR-0743, and what the driver does with an
  out-of-range `BigInt`, `-0`, a `Uint8Array` and UUID text

## Running it

From this directory, with the Relate CLI built from the pinned commit:

```sh
cargo build
npm ci
timeout 300 node scripts/run-checks.js /path/to/relate \
  "$CARGO_TARGET_DIR/debug/value-representation" /tmp/issue-15-work
```

The stores are created fresh under the work directory given as the third
argument. The run uses ports 7574, 7575, 7787 and 7788. It prints one line
per verdict (`evidence/summary.txt`) and writes every observation to
`evidence/results.json`. `evidence/environment.txt` records the revisions
and a minimal reproduction of the one upstream discrepancy found.

## Results

Every ADR-0010 Verification item passes on both transports and both
targets. Bolt negotiates 5.4. The only HTTP/Bolt differences are the ones
ADR-0010 already expects: UUIDs and vectors are typed over HTTP and plain
strings over Bolt, and byte arrays exist only over Bolt.

- Relate ADR-0743 is on the pinned commit (`08861272`, 2026-12-01) and is
  not in v1.5.0. Typed `Date`, `Duration`, `Point`, `UUID` and `Vector`
  parameters bind their types; JSON-number payloads, `inf`, `1e999` and the
  legacy point object are refused with 400.
- The driver silently wraps an out-of-range `BigInt`: 2^63 is sent as
  -2^63 and 2^64 as 0. ADR-0010's shared range check is therefore needed for
  correctness, not only for matching errors.
- Over Bolt a vector arrives as the text of its Cypher constructor, such as
  `vector([0.1, 0.2], 2, FLOAT)`, using engine type names (`FLOAT`,
  `INTEGER8`, `INTEGER`) rather than the HTTP names (`FLOAT64`, `INT8`,
  `INT64`). A UUID arrives as its canonical lowercase text.
- A byte array can only be sent as a Bolt parameter, is reported by
  `valueType()` as `LIST<INTEGER NOT NULL>`, and cannot be stored. HTTP
  refuses a `Base64` parameter, so an HTTP result never holds one.
- Possible upstream discrepancy: `vector([9007199254740993], 1, INTEGER)`
  returns 9007199254740992 on both transports and in the CLI, although
  Relate ADR-0706 says every coordinate kind stays exact. A typed INT64
  vector parameter keeps the value exactly. This is Cypher behaviour, not a
  transport difference, and does not affect ADR-0010.
