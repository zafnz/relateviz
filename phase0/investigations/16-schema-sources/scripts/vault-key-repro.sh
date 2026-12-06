#!/usr/bin/env bash
# Smallest reproduction of the Markdown vault key behaviour recorded for
# issue #16. Relate's vault guide says a write that leaves a node without
# its label's key is refused; at the pinned revision the write commits and
# every later checkpoint fails until the node is removed.
# Usage: scripts/vault-key-repro.sh WORKDIR   (RELATE names the CLI)
set -uo pipefail
relate="${RELATE:-/home/vscode/src/bin/relate-main}"
vault="${1:?usage: vault-key-repro.sh WORKDIR}/vault-key-repro"
rm -rf "$vault"
mkdir -p "$vault/Book"
printf -- '---\ntype: Book\n---\n' > "$vault/Book/Dune.md"
run() {
  echo "\$ relate --database VAULT $*"
  "$relate" --database "$vault" --mode table "$@" 2>&1 | grep -v '^hint:'
  echo "exit ${PIPESTATUS[0]}"
  echo
}
"$relate" --version | head -1
echo
run --snapshot-format markdown "MATCH (n) RETURN labels(n) AS labels, properties(n) AS properties"
run "CREATE (:Book {pages: 1}) RETURN 1 AS created"
run "MATCH (n) RETURN labels(n) AS labels, properties(n) AS properties"
echo "notes on disk: $(cd "$vault" && find . -name '*.md' -not -path './.relate/*' | sort | tr '\n' ' ')"
echo
run "MATCH (b:Book) WHERE b.name IS NULL DELETE b RETURN count(*) AS deleted"
echo "notes on disk: $(cd "$vault" && find . -name '*.md' -not -path './.relate/*' | sort | tr '\n' ' ')"
