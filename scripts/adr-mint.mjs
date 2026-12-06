// Claims the next ADR number from the ledger branch (ADR-0022). Run it as the
// last step before the pull request holding a drafted ADR
// (docs/adr/DRAFT-<slug>.md) merges; see docs/adr-info.md:
//
//   node scripts/adr-mint.mjs [--remote <name or URL>]
//
// Prints the number, then the claim commit. Record the commit as `claim:` in
// the ADR's frontmatter and rename the file docs/adr/<number>-<slug>.md.
//
// The claim is a signed commit pushed to the ledger without force. Git
// updates a branch atomically, so if someone else claimed first the push is
// rejected, and the script fetches again and retries.

import { ADR_DIR, FIRST_MINTED, LEDGER_BRANCH, adrNumber, fail, git, pad, tryGit } from './adr-ledger.mjs'

const PROGRAM = 'adr-mint'
const ATTEMPTS = 10

const remoteIndex = process.argv.indexOf('--remote')
const remote = remoteIndex > 0 ? process.argv[remoteIndex + 1] : 'origin'
if (!remote) fail(PROGRAM, '--remote needs a value')

process.chdir(git(['rev-parse', '--show-toplevel']))

/** The highest ADR number on the remote's main branch. */
function highestOnMain() {
  git(['fetch', '--quiet', '--no-tags', remote, 'main'])
  const names = git(['ls-tree', '--name-only', 'FETCH_HEAD', `${ADR_DIR}/`]).split('\n')
  return Math.max(0, ...names.map((path) => adrNumber(path.split('/').pop()) ?? 0))
}

/** The ledger's tip and its NEXT, or null when the ledger does not exist yet. */
function ledger() {
  const listed = git(['ls-remote', remote, `refs/heads/${LEDGER_BRANCH}`])
  if (listed === '') return null
  git(['fetch', '--quiet', '--no-tags', remote, `refs/heads/${LEDGER_BRANCH}`])
  const tip = git(['rev-parse', 'FETCH_HEAD'])
  const next = Number(git(['show', `${tip}:NEXT`]))
  if (!Number.isInteger(next)) fail(PROGRAM, `NEXT on ${LEDGER_BRANCH} is not a number`)
  return { tip, next }
}

for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
  const current = ledger()
  const claimed = Math.max(current?.next ?? 0, highestOnMain() + 1, FIRST_MINTED)

  const blob = git(['hash-object', '-w', '--stdin'], { input: `${pad(claimed + 1)}\n` })
  const tree = git(['mktree'], { input: `100644 blob ${blob}\tNEXT\n` })
  const parent = current ? ['-p', current.tip] : []
  // -S signs the claim: the repository accepts only signed commits.
  const commit = git(['commit-tree', '-S', ...parent, '-m', `claim ${pad(claimed)}`, tree])

  if (tryGit(['push', '--quiet', remote, `${commit}:refs/heads/${LEDGER_BRANCH}`]) !== null) {
    console.log(pad(claimed))
    console.log(commit)
    process.exit(0)
  }
  console.error(`${PROGRAM}: ${pad(claimed)} was claimed first; retrying (${attempt}/${ATTEMPTS})`)
}
fail(PROGRAM, `no number claimed after ${ATTEMPTS} attempts`)
