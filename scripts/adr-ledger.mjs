// Shared by adr-mint.mjs and check-adr-numbers.mjs: the ADR number ledger
// (ADR-0022). The ledger is a branch holding one file, NEXT, with the next
// unclaimed ADR number; each commit on it claims one number.

import { execFileSync } from 'node:child_process'

export const LEDGER_BRANCH = 'ADR-NUMBER-MINT-DO-NOT-DELETE'
/** Numbers below this were chosen by hand before the ledger existed. */
export const FIRST_MINTED = 22
export const ADR_DIR = 'docs/adr'
export const ADR_FILE = /^(\d{4})-[a-z0-9-]+\.md$/

export function fail(program, message) {
  console.error(`${program}: ${message}`)
  process.exit(1)
}

/** Runs git and returns its trimmed standard output; throws on failure. */
export function git(args, options = {}) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...options }).trim()
}

/** Like git(), but returns null instead of throwing. */
export function tryGit(args, options = {}) {
  try {
    return git(args, options)
  } catch {
    return null
  }
}

export const pad = (n) => String(n).padStart(4, '0')

/** The ADR number of a file name, or null. */
export function adrNumber(fileName) {
  const match = ADR_FILE.exec(fileName)
  return match ? Number(match[1]) : null
}
