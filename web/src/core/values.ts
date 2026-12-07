/**
 * The shared representation of Cypher values (ADR-0010, ADR-0011). Both
 * transport adapters convert results to it and parameters from it.
 *
 * Integers are always `bigint` and Floats always `number`. Maps are plain
 * objects. Every other structured value is an instance of one of the classes
 * below, so a map is never mistaken for one, whatever keys it has.
 */

export type Value =
  | null
  | boolean
  | string
  | number
  | bigint
  | Value[]
  | ValueMap
  | Node
  | Relationship
  | Path
  | Temporal
  | Duration
  | Point
  | Bytes
  | Uuid
  | Vector

export interface ValueMap {
  [key: string]: Value
}

/** A node. `elementId` is opaque and valid only for this session (ADR-0011). */
export class Node {
  readonly elementId: string
  readonly labels: readonly string[]
  readonly properties: ValueMap
  constructor(elementId: string, labels: readonly string[], properties: ValueMap) {
    this.elementId = elementId
    this.labels = labels
    this.properties = properties
  }
}

export class Relationship {
  readonly elementId: string
  readonly type: string
  readonly startElementId: string
  readonly endElementId: string
  readonly properties: ValueMap
  constructor(
    elementId: string,
    type: string,
    startElementId: string,
    endElementId: string,
    properties: ValueMap,
  ) {
    this.elementId = elementId
    this.type = type
    this.startElementId = startElementId
    this.endElementId = endElementId
    this.properties = properties
  }
}

/** A path: `nodes` has one more entry than `relationships`. */
export class Path {
  readonly nodes: readonly Node[]
  readonly relationships: readonly Relationship[]
  constructor(nodes: readonly Node[], relationships: readonly Relationship[]) {
    this.nodes = nodes
    this.relationships = relationships
  }
}

export type TemporalType =
  | 'Date'
  | 'Time'
  | 'LocalTime'
  | 'LocalDateTime'
  | 'OffsetDateTime'
  | 'ZonedDateTime'

export const TEMPORAL_TYPES: readonly TemporalType[] = [
  'Date',
  'Time',
  'LocalTime',
  'LocalDateTime',
  'OffsetDateTime',
  'ZonedDateTime',
]

/**
 * A date or time as canonical text. The transports format some values
 * differently, so the text is normalised: seconds always present, no trailing
 * fractional zeros, and a year outside 0000 to 9999 written with its sign and
 * no leading zeros beyond four digits.
 */
export class Temporal {
  readonly type: TemporalType
  readonly text: string
  constructor(type: TemporalType, text: string) {
    this.type = type
    this.text = canonicalTemporal(type, text)
  }
}

/** A duration. `nanoseconds` is from 0 to 999,999,999 and adds to `seconds`. */
export class Duration {
  readonly months: bigint
  readonly days: bigint
  readonly seconds: bigint
  readonly nanoseconds: bigint
  constructor(months: bigint, days: bigint, seconds: bigint, nanoseconds: bigint) {
    this.months = months
    this.days = days
    this.seconds = seconds
    this.nanoseconds = nanoseconds
  }
}

export class Point {
  readonly srid: number
  /** Two or three coordinates. */
  readonly coordinates: readonly number[]
  constructor(srid: number, coordinates: readonly number[]) {
    this.srid = srid
    this.coordinates = coordinates
  }
}

/** A byte array, which only Bolt delivers. */
export class Bytes {
  readonly base64: string
  constructor(base64: string) {
    this.base64 = base64
  }
}

/** A UUID, which only HTTP delivers as a typed value. */
export class Uuid {
  readonly text: string
  constructor(text: string) {
    this.text = text
  }
}

/** A vector, which only HTTP delivers as a typed value. */
export class Vector {
  /** The Query API's coordinate type name, such as `FLOAT32` or `INT64`. */
  readonly coordinateType: string
  readonly coordinates: readonly (bigint | number)[]
  constructor(coordinateType: string, coordinates: readonly (bigint | number)[]) {
    this.coordinateType = coordinateType
    this.coordinates = coordinates
  }
}

/** True for a Cypher map: a plain object, not one of the classes above. */
export function isMap(value: Value): value is ValueMap {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  )
}

function canonicalTemporal(type: TemporalType, text: string): string {
  let canonical = text.replace(/\.(\d*?)0+(?=$|\D)/, (_, digits: string) => (digits ? `.${digits}` : ''))
  if (type === 'Time' || type === 'LocalTime') {
    canonical = canonical.replace(/^(\d{2}:\d{2})(?=$|[Z+-])/, '$1:00')
  } else {
    canonical = canonical
      .replace(/T(\d{2}:\d{2})(?=$|[Z+\-[])/, 'T$1:00')
      .replace(/^([+-])0*(\d+)(?=-)/, (_, sign: string, digits: string) => sign + digits.padStart(4, '0'))
  }
  return canonical
}

const INT64_MIN = -(2n ** 63n)
const INT64_MAX = 2n ** 63n - 1n

/**
 * Reject a parameter neither transport can send faithfully. The Bolt driver
 * silently wraps an integer outside the signed 64-bit range (ADR-0010).
 */
export function checkParameters(parameters: ValueMap): void {
  const check = (value: Value, where: string): void => {
    if (typeof value === 'bigint') {
      if (value < INT64_MIN || value > INT64_MAX) {
        throw new RangeError(`Parameter ${where}: ${value} is outside the 64-bit integer range`)
      }
    } else if (Array.isArray(value)) {
      value.forEach((item, i) => check(item, `${where}[${i}]`))
    } else if (isMap(value)) {
      for (const [key, item] of Object.entries(value)) check(item, `${where}.${key}`)
    }
  }
  for (const [key, value] of Object.entries(parameters)) check(value, `$${key}`)
}

/** Float text that spells the special values and keeps the sign of zero. */
export function floatText(n: number): string {
  if (Number.isNaN(n)) return 'NaN'
  if (n === Infinity) return 'Infinity'
  if (n === -Infinity) return '-Infinity'
  if (Object.is(n, -0)) return '-0.0'
  return Number.isInteger(n) && Math.abs(n) < 1e21 ? `${n}.0` : String(n)
}

/** ISO 8601 text for a duration, such as `P1M2DT3.5S`. */
export function durationText(d: Duration): string {
  const total = d.seconds * 1_000_000_000n + d.nanoseconds
  const negative = total < 0n
  const abs = negative ? -total : total
  const fraction = (abs % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '')
  const seconds = `${negative ? '-' : ''}${abs / 1_000_000_000n}${fraction ? `.${fraction}` : ''}`
  return `P${d.months}M${d.days}DT${seconds}S`
}

/**
 * Text for a value in a results table: Cypher-like, so that types stay
 * visible. A Float always has a decimal point; strings inside lists and maps
 * are quoted.
 */
export function formatValue(value: Value, nested = false): string {
  if (value === null) return 'null'
  if (typeof value === 'string') return nested ? JSON.stringify(value) : value
  if (typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  if (typeof value === 'number') return floatText(value)
  if (Array.isArray(value)) return `[${value.map((v) => formatValue(v, true)).join(', ')}]`
  if (value instanceof Node) {
    const labels = value.labels.map((l) => `:${l}`).join('')
    return `(${labels}${formatProperties(value.properties)})`
  }
  if (value instanceof Relationship) {
    return `[:${value.type}${formatProperties(value.properties)}]`
  }
  if (value instanceof Path) {
    let text = formatValue(value.nodes[0] ?? null, true)
    value.relationships.forEach((r, i) => {
      const from = value.nodes[i]
      const forward = from === undefined || r.startElementId === from.elementId
      const rel = formatValue(r, true)
      text += forward ? `-${rel}->` : `<-${rel}-`
      text += formatValue(value.nodes[i + 1] ?? null, true)
    })
    return text
  }
  if (value instanceof Temporal) return nested ? `${value.type}(${value.text})` : value.text
  if (value instanceof Duration) return durationText(value)
  if (value instanceof Point) {
    const names = ['x', 'y', 'z']
    const coords = value.coordinates.map((c, i) => `${names[i]}: ${floatText(c)}`).join(', ')
    return `point({srid: ${value.srid}, ${coords}})`
  }
  if (value instanceof Bytes) return `bytes(${value.base64})`
  if (value instanceof Uuid) return `uuid(${value.text})`
  if (value instanceof Vector) {
    const coords = value.coordinates.map((c) => (typeof c === 'bigint' ? String(c) : floatText(c)))
    return `vector([${coords.join(', ')}], ${coords.length}, ${value.coordinateType})`
  }
  return `{${Object.entries(value)
    .map(([k, v]) => `${k}: ${formatValue(v, true)}`)
    .join(', ')}}`
}

function formatProperties(properties: ValueMap): string {
  return Object.keys(properties).length === 0 ? '' : ` ${formatValue(properties, true)}`
}

const TEMPORAL_TYPE_NAMES: Record<TemporalType, string> = {
  Date: 'DATE',
  Time: 'ZONED TIME',
  LocalTime: 'LOCAL TIME',
  LocalDateTime: 'LOCAL DATETIME',
  OffsetDateTime: 'ZONED DATETIME',
  ZonedDateTime: 'ZONED DATETIME',
}

/** The order in which Cypher lists the members of a union type. */
const TYPE_ORDER = [
  'NULL',
  'BOOLEAN',
  'STRING',
  'INTEGER',
  'FLOAT',
  'DATE',
  'LOCAL TIME',
  'ZONED TIME',
  'LOCAL DATETIME',
  'ZONED DATETIME',
  'DURATION',
  'POINT',
  'NODE',
  'RELATIONSHIP',
]

const typeRank = (name: string) => {
  const rank = TYPE_ORDER.indexOf(name)
  return rank === -1 ? TYPE_ORDER.length : rank
}

/**
 * A value's Cypher type name, as `valueType()` spells it without `NOT
 * NULL`. A list's element type is the union of its elements' types.
 */
export function typeName(value: Value): string {
  if (value === null) return 'NULL'
  if (typeof value === 'boolean') return 'BOOLEAN'
  if (typeof value === 'bigint') return 'INTEGER'
  if (typeof value === 'number') return 'FLOAT'
  if (typeof value === 'string') return 'STRING'
  if (Array.isArray(value)) {
    const types = [...new Set(value.map(typeName))].sort((a, b) => typeRank(a) - typeRank(b) || a.localeCompare(b))
    return `LIST<${types.length === 0 ? 'NOTHING' : types.join(' | ')}>`
  }
  if (value instanceof Node) return 'NODE'
  if (value instanceof Relationship) return 'RELATIONSHIP'
  if (value instanceof Path) return 'PATH'
  if (value instanceof Temporal) return TEMPORAL_TYPE_NAMES[value.type]
  if (value instanceof Duration) return 'DURATION'
  if (value instanceof Point) return 'POINT'
  if (value instanceof Bytes) return 'BYTES'
  if (value instanceof Uuid) return 'UUID'
  if (value instanceof Vector) return `VECTOR<${value.coordinateType}>(${value.coordinates.length})`
  return 'MAP'
}
