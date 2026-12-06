import neo4j from 'neo4j-driver-lite'
import { describe, expect, test } from 'vitest'
import { fromBolt, toBolt } from './bolt.ts'
import { Bytes, Duration, Node, Path, Point, Relationship, Temporal, Uuid, Vector } from './values.ts'

const { int, types } = neo4j

const a = new types.Node(int(0), ['T'], { x: 1n }, '4:x:n0')
const b = new types.Node(int(1), [], {}, '4:x:n1')
const r = new types.Relationship(int(0), int(1), int(0), 'R', {}, '5:x:r0', '4:x:n1', '4:x:n0')

describe('fromBolt', () => {
  test('keeps Integer and Float apart', () => {
    expect(fromBolt(9007199254740993n)).toBe(9007199254740993n)
    expect(fromBolt(int('9007199254740993'))).toBe(9007199254740993n)
    expect(fromBolt(1)).toBe(1)
  })

  test('reads nodes, relationships and paths by element ID', () => {
    expect(fromBolt(a)).toStrictEqual(new Node('4:x:n0', ['T'], { x: 1n }))
    expect(fromBolt(r)).toStrictEqual(new Relationship('5:x:r0', 'R', '4:x:n1', '4:x:n0', {}))
    const path = new types.Path(b, a, [new types.PathSegment(b, r, a)])
    expect(fromBolt(path)).toStrictEqual(
      new Path([new Node('4:x:n1', [], {}), new Node('4:x:n0', ['T'], { x: 1n })], [
        new Relationship('5:x:r0', 'R', '4:x:n1', '4:x:n0', {}),
      ]),
    )
  })

  test('reads typed values in the same form as HTTP', () => {
    expect(fromBolt(new types.Duration(0n, 0n, -1n, 500_000_000n))).toStrictEqual(new Duration(0n, 0n, -1n, 500_000_000n))
    expect(fromBolt(new types.Point(4979, 1.5, -2.25, 3))).toStrictEqual(new Point(4979, [1.5, -2.25, 3]))
    expect(fromBolt(new types.LocalTime(12, 0, 0, 500_000_000))).toStrictEqual(new Temporal('LocalTime', '12:00:00.5'))
    expect(fromBolt(new types.DateTime(2024, 3, 31, 3, 30, 0, 250_000_000, 7200, 'Europe/Paris'))).toStrictEqual(
      new Temporal('ZonedDateTime', '2024-03-31T03:30:00.25+02:00[Europe/Paris]'),
    )
    expect(fromBolt(new types.DateTime(2024, 6, 1, 12, 0, 0, 500_000_000, -19800))).toStrictEqual(
      new Temporal('OffsetDateTime', '2024-06-01T12:00:00.5-05:30'),
    )
    expect(fromBolt(new Int8Array([1, 2, -1]))).toStrictEqual(new Bytes('AQL/'))
  })

  test('reads a map with a driver marker key as a map', () => {
    expect(fromBolt({ __isNode__: true })).toStrictEqual({ __isNode__: true })
    expect(fromBolt({ __isDate__: true, x: 1n })).toStrictEqual({ __isDate__: true, x: 1n })
  })

  test('leaves UUIDs and vectors as the strings Relate sends over Bolt', () => {
    expect(fromBolt('vector([0.1, 0.2], 2, FLOAT)')).toBe('vector([0.1, 0.2], 2, FLOAT)')
  })
})

describe('toBolt', () => {
  test('round-trips typed values through the driver types', () => {
    const values = [
      new Temporal('Date', '2024-01-02'),
      new Temporal('Time', '03:04:05.12+01:00'),
      new Temporal('LocalTime', '03:04:05'),
      new Temporal('LocalDateTime', '1969-12-31T23:59:59.000000001'),
      new Temporal('OffsetDateTime', '2024-06-01T12:00:00.5-05:30'),
      new Temporal('ZonedDateTime', '2024-03-31T03:30:00.25+02:00[Europe/Paris]'),
      new Temporal('OffsetDateTime', '2024-01-01T12:00:00+01:00:30'),
      new Temporal('Time', '12:00:00-00:00:30'),
      new Temporal('Date', '-0001-01-01'),
      new Temporal('Date', '+12345-01-01'),
      new Duration(14n, 3n, -1n, 500_000_000n),
      new Point(7203, [1.5, -2.25]),
      new Bytes('AQL/'),
      [1n, 1.5, { nested: 'map' }],
    ]
    for (const value of values) expect(fromBolt(toBolt(value))).toStrictEqual(value)
  })

  test('sends UUIDs and vectors as text and lists', () => {
    expect(toBolt(new Uuid('6f9619ff-8b86-d011-b42d-00cf4fc964ff'))).toBe('6f9619ff-8b86-d011-b42d-00cf4fc964ff')
    expect(toBolt(new Vector('INT64', [1n]))).toStrictEqual([1n])
  })
})
