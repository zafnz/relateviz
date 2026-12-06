#!/usr/bin/env bash
# Recreate the disposable Phase 0 stores in
# investigations/phase0/phase0-work/ from fixtures/graph.cypher using the
# reference Relate CLI. Existing stores in phase0-work/ are deleted first.
# Set RELATE to override the CLI path.
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
relate="${RELATE:-$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)/../bin/linux/relate}"
work="$here/phase0-work"

"$relate" --version
rm -rf "$work"
mkdir -p "$work"

"$relate" query --database "$work/reference.rl" < "$here/fixtures/graph.cypher"
"$relate" query --database "$work/reference-dir" < "$here/fixtures/graph.cypher"

for store in reference.rl reference-dir; do
  echo "$store:"
  "$relate" query --database "$work/$store" --mode table \
    "MATCH (n) WITH count(n) AS nodes MATCH ()-[r]->() RETURN nodes, count(r) AS relationships"
done
