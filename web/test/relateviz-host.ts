/**
 * Vitest global setup: starts the built `relateviz` executable on a
 * temporary in-memory database for the transport checks in
 * `src/core/transports.test.ts`, and stops it after the run.
 *
 * The executable is `$RELATEVIZ_BIN` if set, which must exist, otherwise
 * Cargo's debug build if there is one. Without either, the transport checks
 * are skipped. Build it with `cargo build` from the repository root.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  interface ProvidedContext {
    /** The UI URL of the running executable, or `null` when there is none. */
    relatevizUrl: string | null
  }
}

/** The longest the executable may take to print its URL. */
const STARTUP_TIMEOUT_MS = 60_000

function findBinary(): string | undefined {
  const explicit = process.env['RELATEVIZ_BIN']
  if (explicit !== undefined && explicit !== '') {
    if (!existsSync(explicit)) throw new Error(`RELATEVIZ_BIN names ${explicit}, which does not exist`)
    return explicit
  }
  const target = process.env['CARGO_TARGET_DIR'] ?? join(import.meta.dirname, '..', '..', 'target')
  const binary = join(target, 'debug', process.platform === 'win32' ? 'relateviz.exe' : 'relateviz')
  return existsSync(binary) ? binary : undefined
}

export default async function setup(project: TestProject): Promise<(() => void) | undefined> {
  const binary = findBinary()
  if (binary === undefined) {
    project.provide('relatevizUrl', null)
    return undefined
  }
  const child = spawn(binary, [':memory:', '--no-browser', '--ui', '0'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const url = await new Promise<string>((resolve, reject) => {
    let output = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`${binary} did not print its URL within ${STARTUP_TIMEOUT_MS} ms:\n${output}`))
    }, STARTUP_TIMEOUT_MS)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      output += chunk
      const match = /RelateViz is serving at (\S+)/.exec(output)
      if (match?.[1] !== undefined) {
        clearTimeout(timer)
        resolve(match[1])
      }
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`${binary} exited with ${code}:\n${output}`))
    })
  })
  project.provide('relatevizUrl', url)
  return () => {
    child.kill()
  }
}
