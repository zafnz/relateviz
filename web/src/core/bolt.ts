/**
 * The Bolt transport adapter: the Neo4j JavaScript driver over WebSocket
 * (ADR-0009, ADR-0010). Only auto-commit statements are used, never the
 * driver's managed transaction functions, which retry.
 */

import neo4j, { type AuthToken, type Driver } from 'neo4j-driver-lite'
import { type Connection, type ConnectionSettings, DatabaseError, type ErrorKind } from './connection.ts'
import {
  Bytes,
  checkParameters,
  Duration,
  isMap,
  Node,
  Path,
  Point,
  Relationship,
  Temporal,
  Uuid,
  type Value,
  type ValueMap,
  Vector,
} from './values.ts'

// The driver's browser module has only a default export (see vite.config.ts).
const { int, isDate, isDateTime, isDuration, isLocalDateTime, isLocalTime, isNode, isPath, isPoint } = neo4j
const { isRelationship, isTime } = neo4j
const {
  Date: BoltDate,
  DateTime: BoltDateTime,
  Duration: BoltDuration,
  LocalDateTime: BoltLocalDateTime,
  LocalTime: BoltLocalTime,
  Point: BoltPoint,
  Time: BoltTime,
} = neo4j.types

/** The lowest Bolt version with element IDs (ADR-0009, ADR-0011). */
const MINIMUM_BOLT_VERSION = 5

/** Connect, and refuse a server that negotiates a Bolt version below 5. */
export async function connectBolt(settings: ConnectionSettings): Promise<Connection> {
  const auth: AuthToken =
    settings.user === ''
      ? { scheme: 'none', credentials: '' }
      : { scheme: 'basic', principal: settings.user, credentials: settings.password }
  let driver: Driver
  try {
    // The driver types its plain options object as a class.
    // oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment
    driver = neo4j.driver(settings.url.trim(), auth, { useBigInt: true })
  } catch (error) {
    throw failure(error)
  }
  try {
    const info = await driver.getServerInfo()
    const version = info.protocolVersion ?? 0
    if (version < MINIMUM_BOLT_VERSION) {
      throw new DatabaseError(
        'transport',
        `The server speaks Bolt ${version}; RelateViz needs Bolt ${MINIMUM_BOLT_VERSION} or later`,
      )
    }
  } catch (error) {
    await driver.close()
    throw error instanceof DatabaseError ? error : failure(error)
  }

  return {
    transport: 'bolt',
    target: settings.url,
    async run(statement: string, parameters: ValueMap = {}) {
      checkParameters(parameters)
      const session = driver.session()
      try {
        const result = session.run(
          statement,
          Object.fromEntries(Object.entries(parameters).map(([k, v]) => [k, toBolt(v)])),
        )
        const fields = await result.keys()
        const { records } = await result
        return {
          fields: [...fields],
          // By position: the driver's lookup by name fails for a column
          // named `__proto__`.
          rows: records.map((record) => fields.map((_, i) => fromBolt(record.get(i)))),
        }
      } catch (error) {
        throw failure(error)
      } finally {
        await session.close()
      }
    },
    async close() {
      await driver.close()
    },
  }
}

function failure(error: unknown): DatabaseError {
  if (error instanceof DatabaseError) return error
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined
  const message = error instanceof Error ? error.message : String(error)
  let kind: ErrorKind = 'transport'
  if (code?.startsWith('Neo.ClientError.Security.') === true) kind = 'auth'
  else if (code?.startsWith('Neo.') === true) kind = 'database'
  return new DatabaseError(kind, message, code)
}

const big = (n: { toString(): string }): bigint => BigInt(n.toString())

const mapValues = (object: Record<string, unknown>): ValueMap =>
  Object.fromEntries(Object.entries(object).map(([k, v]) => [k, fromBolt(v)]))

function toBase64(bytes: Int8Array | Uint8Array): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)))
}

function node(v: { elementId: string; labels: string[]; properties: Record<string, unknown> }): Node {
  return new Node(v.elementId, v.labels, mapValues(v.properties))
}

function relationship(v: {
  elementId: string
  type: string
  startNodeElementId: string
  endNodeElementId: string
  properties: Record<string, unknown>
}): Relationship {
  return new Relationship(v.elementId, v.type, v.startNodeElementId, v.endNodeElementId, mapValues(v.properties))
}

/**
 * Convert one driver value to the shared representation. Relate's Bolt
 * server sends UUIDs and vectors as strings, so they stay strings here
 * (ADR-0010).
 */
export function fromBolt(v: unknown): Value {
  if (v === null || v === undefined) return null
  if (typeof v === 'boolean' || typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint') {
    return v
  }
  if (neo4j.isInt(v)) return big(v)
  if (Array.isArray(v)) return v.map(fromBolt)
  // A Cypher map is a plain object. It is checked before the driver's type
  // tests, which look for marker keys such as `__isNode__` that a map may
  // also have.
  //
  // Known gap: the driver builds maps by assignment, so a map key named
  // `__proto__` is lost before it gets here: `RETURN {`__proto__`: 1, a: 2}`
  // gives `{a: 2}` over Bolt and both keys over HTTP. A map value under that
  // key becomes the object's prototype, so the map is not plain and is
  // refused below. Not worked around: it would mean patching the driver.
  if (typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    return Object.fromEntries(Object.entries(v).map(([k, item]) => [k, fromBolt(item)]))
  }
  // The driver hydrates PackStream bytes as Int8Array.
  if (v instanceof Int8Array || v instanceof Uint8Array) return new Bytes(toBase64(v))
  if (isNode(v)) return node(v)
  if (isRelationship(v)) return relationship(v)
  if (isPath(v)) {
    return new Path(
      [v.start, ...v.segments.map((s) => s.end)].map(node),
      v.segments.map((s) => relationship(s.relationship)),
    )
  }
  if (isDuration(v)) return new Duration(big(v.months), big(v.days), big(v.seconds), big(v.nanoseconds))
  if (isPoint(v)) {
    return new Point(Number(v.srid), v.z === undefined ? [v.x, v.y] : [v.x, v.y, v.z])
  }
  if (isDate(v)) return new Temporal('Date', v.toString())
  if (isLocalTime(v)) return new Temporal('LocalTime', v.toString())
  if (isTime(v)) return new Temporal('Time', v.toString())
  if (isLocalDateTime(v)) return new Temporal('LocalDateTime', v.toString())
  if (isDateTime(v)) {
    return new Temporal(v.timeZoneId != null ? 'ZonedDateTime' : 'OffsetDateTime', v.toString())
  }
  throw new DatabaseError('transport', `Unsupported ${typeof v} value in the result`)
}

const OFFSET = '(Z|[+-]\\d{2}:\\d{2}(?::\\d{2})?)'
const DATE_TIME = new RegExp(
  `^([+-]?\\d{4,})-(\\d{2})-(\\d{2})(?:T(\\d{2}):(\\d{2})(?::(\\d{2})(?:\\.(\\d+))?)?)?${OFFSET}?(?:\\[(.+)\\])?$`,
)
const TIME = new RegExp(`^(\\d{2}):(\\d{2})(?::(\\d{2})(?:\\.(\\d+))?)?${OFFSET}?$`)

const offsetSeconds = (offset: string | undefined): number | undefined =>
  offset === undefined
    ? undefined
    : offset === 'Z'
      ? 0
      : (offset.startsWith('-') ? -1 : 1) *
        (Number(offset.slice(1, 3)) * 3600 + Number(offset.slice(4, 6)) * 60 + Number(offset.slice(7, 9)))

const nanos = (fraction: string | undefined): number => Number((fraction ?? '').padEnd(9, '0'))

function temporalToBolt(value: Temporal): unknown {
  if (value.type === 'Time' || value.type === 'LocalTime') {
    const m = TIME.exec(value.text)
    if (m === null) throw new TypeError(`Unrecognised time ${value.text}`)
    const [h, mi, s, ns] = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0), nanos(m[4])]
    if (value.type === 'LocalTime') return new BoltLocalTime(h, mi, s, ns)
    return new BoltTime(h, mi, s, ns, offsetSeconds(m[5]) ?? 0)
  }
  const m = DATE_TIME.exec(value.text)
  if (m === null) throw new TypeError(`Unrecognised ${value.type} ${value.text}`)
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const [h, mi, s, ns] = [Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0), nanos(m[7])]
  switch (value.type) {
    case 'Date':
      return new BoltDate(y, mo, d)
    case 'LocalDateTime':
      return new BoltLocalDateTime(y, mo, d, h, mi, s, ns)
    case 'OffsetDateTime':
      return new BoltDateTime(y, mo, d, h, mi, s, ns, offsetSeconds(m[8]))
    default:
      return new BoltDateTime(y, mo, d, h, mi, s, ns, offsetSeconds(m[8]), m[9])
  }
}

/** Convert a shared value to a driver parameter. */
export function toBolt(value: Value): unknown {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(toBolt)
  if (value instanceof Temporal) return temporalToBolt(value)
  if (value instanceof Duration) {
    return new BoltDuration(int(value.months), int(value.days), int(value.seconds), int(value.nanoseconds))
  }
  if (value instanceof Point) {
    const [x = 0, y = 0, z] = value.coordinates
    return new BoltPoint(value.srid, x, y, z)
  }
  if (value instanceof Bytes) {
    return new Int8Array(Uint8Array.from(atob(value.base64), (c) => c.charCodeAt(0)).buffer)
  }
  // Bolt has no UUID or vector structure, so Relate's Bolt server takes them
  // as text and a list.
  if (value instanceof Uuid) return value.text
  if (value instanceof Vector) return [...value.coordinates]
  if (isMap(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toBolt(v)]))
  throw new TypeError('Nodes, relationships and paths cannot be sent as parameters')
}
