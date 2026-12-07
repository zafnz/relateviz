import { describe, expect, test } from 'vitest'
import {
  checkParameters,
  Duration,
  durationText,
  floatText,
  formatValue,
  isMap,
  Node,
  Path,
  Point,
  Relationship,
  Temporal,
  typeName,
  Uuid,
  type Value,
  Vector,
} from './values.ts'

describe('checkParameters', () => {
  test('accepts the 64-bit integer limits', () => {
    expect(() => checkParameters({ low: -(2n ** 63n), high: 2n ** 63n - 1n })).not.toThrow()
  })

  test('rejects integers outside the 64-bit range, wherever they are', () => {
    expect(() => checkParameters({ v: 2n ** 63n })).toThrow(/\$v: 9223372036854775808 is outside/)
    expect(() => checkParameters({ v: [1n, { deep: -(2n ** 63n) - 1n }] })).toThrow(/\$v\[1\]\.deep/)
  })
})

test('floatText keeps Floats distinct from Integers and spells special values', () => {
  expect([1, 0.5, -0, NaN, Infinity, -Infinity, 1e300].map(floatText)).toStrictEqual([
    '1.0',
    '0.5',
    '-0.0',
    'NaN',
    'Infinity',
    '-Infinity',
    '1e+300',
  ])
})

test('durationText writes seconds and nanoseconds together', () => {
  expect(durationText(new Duration(14n, 3n, 4n, 500_000_000n))).toBe('P14M3DT4.5S')
  expect(durationText(new Duration(0n, 0n, -1n, 500_000_000n))).toBe('P0M0DT-0.5S')
  expect(durationText(new Duration(0n, 0n, 0n, 1n))).toBe('P0M0DT0.000000001S')
})

test('Temporal writes seconds and years in one form, whichever transport it came from', () => {
  expect(new Temporal('Time', '12:00Z').text).toBe('12:00:00Z')
  expect(new Temporal('Time', '12:00+01:00:30').text).toBe('12:00:00+01:00:30')
  expect(new Temporal('LocalTime', '12:00').text).toBe('12:00:00')
  expect(new Temporal('LocalDateTime', '2024-01-01T12:00').text).toBe('2024-01-01T12:00:00')
  expect(new Temporal('ZonedDateTime', '2024-01-01T12:00[UTC]').text).toBe('2024-01-01T12:00:00[UTC]')
  expect(new Temporal('Date', '-000001-01-01').text).toBe('-0001-01-01')
  expect(new Temporal('Date', '+012345-01-01').text).toBe('+12345-01-01')
  expect(new Temporal('Date', '2024-01-01').text).toBe('2024-01-01')
})

test('Temporal removes trailing zeros of fractional seconds', () => {
  expect(new Temporal('LocalTime', '12:00:00.500000000').text).toBe('12:00:00.5')
  expect(new Temporal('OffsetDateTime', '2024-06-01T12:00:00.000-05:30').text).toBe('2024-06-01T12:00:00-05:30')
})

test('isMap is true only for plain objects', () => {
  expect(isMap({ $type: 'Node' })).toBe(true)
  expect(isMap(new Node('n1', [], {}))).toBe(false)
  expect(isMap([])).toBe(false)
  expect(isMap(null)).toBe(false)
})

describe('formatValue', () => {
  const alice = new Node('n1', ['Person'], { name: 'Alice', age: 42n })
  const bob = new Node('n2', ['Person'], { name: 'Bob' })
  const knows = new Relationship('r1', 'KNOWS', 'n1', 'n2', {})

  test('shows scalars with their types visible', () => {
    expect(formatValue(null)).toBe('null')
    expect(formatValue('text')).toBe('text')
    expect(formatValue(9007199254740993n)).toBe('9007199254740993')
    expect(formatValue(2)).toBe('2.0')
    expect(formatValue(['a', 1n, 1.5])).toBe('["a", 1, 1.5]')
  })

  test('shows graph values', () => {
    expect(formatValue(alice)).toBe('(:Person {name: "Alice", age: 42})')
    expect(formatValue(knows)).toBe('[:KNOWS]')
    expect(formatValue(new Path([alice, bob], [knows]))).toBe(
      '(:Person {name: "Alice", age: 42})-[:KNOWS]->(:Person {name: "Bob"})',
    )
    expect(formatValue(new Path([bob, alice], [knows]))).toBe(
      '(:Person {name: "Bob"})<-[:KNOWS]-(:Person {name: "Alice", age: 42})',
    )
  })

  test('shows typed values', () => {
    expect(formatValue(new Point(4326, [1.5, 2]))).toBe('point({srid: 4326, x: 1.5, y: 2.0})')
    expect(formatValue(new Uuid('6f9619ff-8b86-d011-b42d-00cf4fc964ff'))).toBe(
      'uuid(6f9619ff-8b86-d011-b42d-00cf4fc964ff)',
    )
    expect(formatValue(new Vector('INT64', [1n, 2n]))).toBe('vector([1, 2], 2, INT64)')
    expect(formatValue({ when: new Temporal('Date', '2024-01-02') })).toBe('{when: Date(2024-01-02)}')
  })
})

const typeNames: [Value, string][] = [
  [null, 'NULL'],
  [9007199254740993n, 'INTEGER'],
  [1, 'FLOAT'],
  [[], 'LIST<NOTHING>'],
  [[1n, 'a', true, 1n], 'LIST<BOOLEAN | STRING | INTEGER>'],
  [[[1n]], 'LIST<LIST<INTEGER>>'],
  [{ a: 1n }, 'MAP'],
  [new Temporal('Time', '12:00:00+01:00'), 'ZONED TIME'],
  [new Vector('FLOAT32', [1, 2]), 'VECTOR<FLOAT32>(2)'],
  [new Uuid('00000000-0000-0000-0000-000000000000'), 'UUID'],
]

test.each(typeNames)('typeName of value %# is %s', (value, expected) => {
  expect(typeName(value)).toBe(expected)
})
