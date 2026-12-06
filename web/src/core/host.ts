/** What the native host told the page, or `static` for any other server. */
export type Host =
  | { kind: 'static' }
  | {
      kind: 'native'
      /** The local database the host serves, if it opened one. */
      database: { name: string; readOnly: boolean } | null
      /** A database URL from the command line, to prefill the connection screen. */
      url: string | null
    }

/**
 * Ask the session endpoint whether a native host served the page (ADR-0002).
 * Anything other than its JSON answer means a plain static server.
 */
export async function detectHost(fetchFn: typeof fetch = globalThis.fetch.bind(globalThis)): Promise<Host> {
  let session: unknown
  try {
    const response = await fetchFn('relateviz/session', { cache: 'no-store' })
    if (!response.ok || !(response.headers.get('content-type') ?? '').startsWith('application/json')) {
      return { kind: 'static' }
    }
    session = await response.json()
  } catch {
    return { kind: 'static' }
  }
  const get = (value: unknown, key: string): unknown =>
    typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
  const db = get(session, 'database')
  const name = get(db, 'name')
  const url = get(session, 'url')
  return {
    kind: 'native',
    database: typeof name === 'string' ? { name, readOnly: get(db, 'readOnly') === true } : null,
    url: typeof url === 'string' ? url : null,
  }
}
