// Checks ADR numbers (ADR-0022):
//
//   node scripts/check-adr-numbers.mjs [--base <revision>] [--remote <name>]
//
// Always: no two ADRs in docs/adr share a number.
// With --base: every ADR added or renamed since <revision>, numbered from
// FIRST_MINTED up, names in its frontmatter `claim:` a commit on the ledger
// branch whose subject is `claim <its number>`; and none is a DRAFT- file.

import { readdirSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { ADR_DIR, FIRST_MINTED, LEDGER_BRANCH, adrNumber, fail, git, pad, tryGit } from './adr-ledger.mjs'

const PROGRAM = 'check-adr-numbers'

function option(name) {
  const index = process.argv.indexOf(name)
  return index > 0 ? process.argv[index + 1] : undefined
}
const base = option('--base')
const remote = option('--remote') ?? 'origin'

process.chdir(git(['rev-parse', '--show-toplevel']))
const problems = []

const byNumber = new Map()
for (const name of readdirSync(ADR_DIR)) {
  const number = adrNumber(name)
  if (number === null) continue
  byNumber.set(number, [...(byNumber.get(number) ?? []), name])
}
for (const [number, names] of byNumber) {
  if (names.length > 1) problems.push(`ADR-${pad(number)} is used by ${names.join(' and ')}`)
}

if (base !== undefined) {
  const ledgerRef = `refs/remotes/${remote}/${LEDGER_BRANCH}`
  const fetched =
    tryGit(['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${LEDGER_BRANCH}:${ledgerRef}`]) !== null
  const added = git(['diff', '--name-only', '--diff-filter=AR', base, 'HEAD', '--', `${ADR_DIR}/`])
    .split('\n')
    .filter(Boolean)
  for (const path of added) {
    const name = basename(path)
    const number = adrNumber(name)
    if (name.startsWith('DRAFT-')) {
      problems.push(`${path} is a draft; claim a number with \`node scripts/adr-mint.mjs\` and rename it before it merges`)
      continue
    }
    if (number === null) {
      problems.push(`${path} is not named <four-digit number>-<slug>.md`)
      continue
    }
    if (number < FIRST_MINTED) continue
    const frontmatter = /^---\n([\s\S]*?)\n---/.exec(readFileSync(path, 'utf8'))?.[1] ?? ''
    const claim = /^claim:\s*([0-9a-f]{40})\s*$/m.exec(frontmatter)?.[1]
    const mint = 'claim a number with `node scripts/adr-mint.mjs`'
    if (!claim) {
      problems.push(`${name} has no \`claim:\` in its frontmatter; ${mint}`)
    } else if (!fetched) {
      problems.push(`${name}: cannot fetch ${LEDGER_BRANCH} from ${remote} to check its claim`)
    } else if (tryGit(['merge-base', '--is-ancestor', claim, ledgerRef]) === null) {
      problems.push(`${name}: claim ${claim} is not on ${LEDGER_BRANCH}; ${mint}`)
    } else if (git(['log', '-1', '--format=%s', claim]) !== `claim ${pad(number)}`) {
      problems.push(`${name}: claim ${claim} claimed a different number; ${mint}`)
    }
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`${PROGRAM}: ${problem}`)
  process.exit(1)
}
console.log('ADR numbers are unique and every new ADR has a valid claim.')
