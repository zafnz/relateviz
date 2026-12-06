import type { Value, ValueMap } from './values.ts'

export type Transport = 'http' | 'bolt'

/** The rows of one statement's result, in the shared representation. */
export interface QueryResult {
  fields: string[]
  rows: Value[][]
}

/**
 * One database connection through a transport adapter (ADR-0009). Features
 * use only this interface and never branch on the transport.
 */
export interface Connection {
  readonly transport: Transport
  /** What the connection is to, for display. */
  readonly target: string
  /** Run one auto-commit statement. Never retried. */
  run(statement: string, parameters?: ValueMap): Promise<QueryResult>
  close(): Promise<void>
}

/**
 * What failed (ADR-0009):
 * - `transport`: no usable answer from the database;
 * - `auth`: the database refused the credentials;
 * - `database`: the database answered the statement with an error.
 */
export type ErrorKind = 'transport' | 'auth' | 'database'

export class DatabaseError extends Error {
  readonly kind: ErrorKind
  /** The server's error code, when it gave one. */
  readonly code: string | undefined
  constructor(kind: ErrorKind, message: string, code?: string) {
    super(message)
    this.name = 'DatabaseError'
    this.kind = kind
    this.code = code
  }
}

const ERROR_TITLES: Record<ErrorKind, string> = {
  transport: 'Connection error',
  auth: 'Authentication failed',
  database: 'Database error',
}

/** A one-line message for a failed connection or statement. */
export function describeError(error: unknown): string {
  if (error instanceof DatabaseError) {
    const code = error.code === undefined ? '' : ` (${error.code})`
    return `${ERROR_TITLES[error.kind]}: ${error.message}${code}`
  }
  return error instanceof Error ? error.message : String(error)
}

/** Where to connect and as whom. Empty `user` sends no credentials. */
export interface ConnectionSettings {
  url: string
  user: string
  password: string
}

/** The transport a database URL names, or `undefined` for an unsupported one. */
export function transportFor(url: string): Transport | undefined {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url.trim())?.[1]?.toLowerCase()
  if (scheme === 'http' || scheme === 'https') return 'http'
  if (scheme !== undefined && /^(bolt|neo4j)(\+s|\+ssc)?$/.test(scheme)) return 'bolt'
  return undefined
}

/**
 * The database URLs of the page's own origin, through which a native host
 * serves its local database (ADR-0002).
 */
export function embeddedUrls(
  location: Pick<Location, 'protocol' | 'host' | 'hostname' | 'port'>,
): { http: string; bolt: string } {
  const secure = location.protocol === 'https:'
  // The Bolt driver would otherwise assume its own default port.
  const port = location.port || (secure ? '443' : '80')
  return {
    http: `${location.protocol}//${location.host}`,
    bolt: `${secure ? 'bolt+s' : 'bolt'}://${location.hostname}:${port}`,
  }
}
