/**
 * The HTTP transport adapter: the Query API's typed JSON format over `fetch`
 * (ADR-0009, ADR-0010).
 */

import { type Connection, type ConnectionSettings, DatabaseError, type QueryResult } from './connection.ts'
import {
  Bytes,
  checkParameters,
  Duration,
  durationText,
  floatText,
  isMap,
  Node,
  Path,
  Point,
  Relationship,
  Temporal,
  TEMPORAL_TYPES,
  type TemporalType,
  Uuid,
  type Value,
  type ValueMap,
  Vector,
} from './values.ts'

/** The typed request and response format of the Query API. */
const MEDIA_TYPE = 'application/vnd.neo4j.query'
/** Relate's default database namespace. */
const DATABASE = 'neo4j'

/** A value in the Query API's typed format: `{ $type, _value }`. */
export type TypedJson = Readonly<Record<string, unknown>>

export function connectHttp(
  settings: ConnectionSettings,
  fetchFn: typeof fetch = globalThis.fetch.bind(globalThis),
): Connection {
  const url = `${settings.url.trim().replace(/\/+$/, '')}/db/${DATABASE}/query/v2`
  const headers: Record<string, string> = { 'Content-Type': MEDIA_TYPE, Accept: MEDIA_TYPE }
  if (settings.user !== '') {
    headers['Authorization'] = `Basic ${base64Utf8(`${settings.user}:${settings.password}`)}`
  }

  return {
    transport: 'http',
    target: settings.url,
    async run(statement: string, parameters: ValueMap = {}): Promise<QueryResult> {
      checkParameters(parameters)
      const body = JSON.stringify({
        statement,
        parameters: Object.fromEntries(Object.entries(parameters).map(([k, v]) => [k, toHttp(v)])),
      })
      let response: Response
      try {
        response = await fetchFn(url, { method: 'POST', headers, body })
      } catch (error) {
        throw new DatabaseError('transport', `Could not reach ${settings.url}: ${String(error)}`)
      }
      const envelope: unknown = await response.json().catch(() => null)
      const errors = field(envelope, 'errors')
      const failure: unknown = Array.isArray(errors) ? errors[0] : undefined
      const message = optionalText(field(failure, 'message'))
      const code = optionalText(field(failure, 'code'))
      if (response.status === 401 || response.status === 403) {
        throw new DatabaseError('auth', message ?? `HTTP ${response.status}`, code)
      }
      if (failure !== undefined) {
        throw new DatabaseError('database', message ?? 'unknown error', code)
      }
      const data = field(envelope, 'data')
      if (!response.ok || data === undefined) {
        throw new DatabaseError('transport', `Unexpected HTTP ${response.status} from ${url}`)
      }
      return {
        fields: list(field(data, 'fields')).map(text),
        rows: list(field(data, 'values')).map((row) => list(row).map(fromHttp)),
      }
    },
    async close() {},
  }
}

function base64Utf8(value: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(value)))
}

// Readers for the untyped JSON of a response. A value of the wrong shape is
// a transport error: the server did not speak the format.

function malformed(what: string): DatabaseError {
  return new DatabaseError('transport', `Malformed Query API response: expected ${what}`)
}

/** `value[key]`, or `undefined` when `value` is not an object. */
function field(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined
  const item: unknown = Reflect.get(value, key)
  return item
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw malformed('a string')
  return value
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw malformed('a list')
  return value
}

function map(value: unknown): ValueMap {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw malformed('a map')
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fromHttp(v)]))
}

function isTemporalType(type: string): type is TemporalType {
  return TEMPORAL_TYPES.some((t) => t === type)
}

function node(value: unknown): Node {
  return new Node(
    text(field(value, '_element_id')),
    list(field(value, '_labels')).map(text),
    map(field(value, '_properties')),
  )
}

function relationship(value: unknown): Relationship {
  return new Relationship(
    text(field(value, '_element_id')),
    text(field(value, '_type')),
    text(field(value, '_start_node_element_id')),
    text(field(value, '_end_node_element_id')),
    map(field(value, '_properties')),
  )
}

/** Convert one typed Query API value to the shared representation. */
export function fromHttp(typed: unknown): Value {
  const type = text(field(typed, '$type'))
  const v = field(typed, '_value')
  switch (type) {
    case 'Null':
      return null
    case 'Boolean':
      if (typeof v !== 'boolean') throw malformed('a boolean')
      return v
    case 'String':
      return text(v)
    case 'Integer':
      return BigInt(text(v))
    case 'Float':
      return Number(text(v))
    case 'List':
      return list(v).map(fromHttp)
    case 'Map':
      return map(v)
    case 'Node':
      return node(v)
    case 'Relationship':
      return relationship(v)
    case 'Path': {
      const parts = list(v).map((part) => field(part, '_value'))
      return new Path(
        parts.filter((_, i) => i % 2 === 0).map(node),
        parts.filter((_, i) => i % 2 === 1).map(relationship),
      )
    }
    case 'Duration':
      return parseDuration(text(v))
    case 'Point':
      return parsePoint(text(v))
    case 'Base64':
      return new Bytes(text(v))
    case 'UUID':
      return new Uuid(text(v))
    case 'Vector': {
      const coordinateType = text(field(v, 'coordinatesType'))
      const integer = coordinateType.startsWith('INT')
      const coordinates = list(field(v, 'coordinates')).map(text)
      return new Vector(
        coordinateType,
        coordinates.map((c) => (integer ? BigInt(c) : Number(c))),
      )
    }
    default:
      if (isTemporalType(type)) return new Temporal(type, text(v))
      throw new DatabaseError('transport', `Unsupported value type ${type} in the result`)
  }
}

const mapValues = <T, U>(object: Record<string, T>, fn: (value: T) => U): Record<string, U> =>
  Object.fromEntries(Object.entries(object).map(([k, v]) => [k, fn(v)]))

/** Convert a shared value to a typed Query API parameter. */
export function toHttp(value: Value): TypedJson {
  if (value === null) return { $type: 'Null', _value: null }
  if (typeof value === 'bigint') return { $type: 'Integer', _value: value.toString() }
  if (typeof value === 'number') return { $type: 'Float', _value: floatText(value) }
  if (typeof value === 'boolean') return { $type: 'Boolean', _value: value }
  if (typeof value === 'string') return { $type: 'String', _value: value }
  if (Array.isArray(value)) return { $type: 'List', _value: value.map(toHttp) }
  if (value instanceof Temporal) return { $type: value.type, _value: value.text }
  if (value instanceof Duration) return { $type: 'Duration', _value: durationText(value) }
  if (value instanceof Point) {
    const z = value.coordinates.length === 3 ? ' Z' : ''
    const coords = value.coordinates.map(floatText).join(' ')
    return { $type: 'Point', _value: `SRID=${value.srid};POINT${z} (${coords})` }
  }
  if (value instanceof Bytes) return { $type: 'Base64', _value: value.base64 }
  if (value instanceof Uuid) return { $type: 'UUID', _value: value.text }
  if (value instanceof Vector) {
    return {
      $type: 'Vector',
      _value: {
        coordinatesType: value.coordinateType,
        coordinates: value.coordinates.map((c) => (typeof c === 'bigint' ? c.toString() : floatText(c))),
      },
    }
  }
  if (isMap(value)) return { $type: 'Map', _value: mapValues(value, toHttp) }
  throw new TypeError('Nodes, relationships and paths cannot be sent as parameters')
}

const floorDiv = (a: bigint, b: bigint): bigint => a / b - (a % b !== 0n && a < 0n !== b < 0n ? 1n : 0n)

function parseDuration(iso: string): Duration {
  const m =
    /^P(?:(-?\d+)Y)?(?:(-?\d+)M)?(?:(-?\d+)W)?(?:(-?\d+)D)?(?:T(?:(-?\d+)H)?(?:(-?\d+)M)?(?:(-?)(\d+)(?:\.(\d{1,9}))?S)?)?$/.exec(
      iso,
    )
  if (m === null) throw new DatabaseError('transport', `Unrecognised duration ${iso}`)
  const n = (s: string | undefined) => BigInt(s ?? 0)
  const sign = m[7] === '-' ? -1n : 1n
  const total =
    sign * (n(m[8]) * 1_000_000_000n + BigInt((m[9] ?? '').padEnd(9, '0'))) +
    (n(m[5]) * 3600n + n(m[6]) * 60n) * 1_000_000_000n
  const seconds = floorDiv(total, 1_000_000_000n)
  return new Duration(
    n(m[1]) * 12n + n(m[2]),
    n(m[3]) * 7n + n(m[4]),
    seconds,
    total - seconds * 1_000_000_000n,
  )
}

function parsePoint(ewkt: string): Point {
  const m = /^SRID=(\d+);POINT(?: Z)? \(([^)]*)\)$/.exec(ewkt)
  if (m === null) throw new DatabaseError('transport', `Unrecognised point ${ewkt}`)
  return new Point(Number(m[1]), (m[2] ?? '').trim().split(/\s+/).map(Number))
}
