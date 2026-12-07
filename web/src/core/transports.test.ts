/**
 * The transport comparison check of ADR-0009 and ADR-0010: the same
 * statements through the HTTP and Bolt adapters, against the real embedded
 * Relate served by the built executable (`test/relateviz-host.ts`), giving
 * the same shared representation. Skipped when no executable is built.
 */

import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest'
import { connect } from './connect.ts'
import { type Connection, DatabaseError, embeddedUrls, type QueryResult } from './connection.ts'
import { collectEntities, Graph, isSchemaQuery, lookupNodes } from './graph.ts'
import {
  Duration,
  Node,
  Path,
  Point,
  Relationship,
  Temporal,
  typeName,
  Uuid,
  type Value,
  type ValueMap,
  Vector,
} from './values.ts'

declare module 'vitest' {
  interface ProvidedContext {
    relatevizUrl: string | null
  }
}

const hostUrl = inject('relatevizUrl')

describe.skipIf(hostUrl === null)('HTTP and Bolt against the embedded Relate', () => {
  let http: Connection
  let bolt: Connection

  beforeAll(async () => {
    const urls = embeddedUrls(new URL(hostUrl ?? ''))
    http = await connect({ url: urls.http, user: '', password: '' })
    bolt = await connect({ url: urls.bolt, user: '', password: '' })
  })

  afterAll(async () => {
    await bolt.close()
  })

  /** Runs on both transports, checks they agree, and returns the result. */
  async function both(statement: string, parameters: ValueMap = {}): Promise<QueryResult> {
    const [overHttp, overBolt] = await Promise.all([http.run(statement, parameters), bolt.run(statement, parameters)])
    expect(overBolt, `${statement} differs between HTTP and Bolt`).toStrictEqual(overHttp)
    return overHttp
  }

  /** The single value of a one-row, one-column result on both transports. */
  async function single(statement: string, parameters: ValueMap = {}): Promise<Value> {
    const { rows } = await both(statement, parameters)
    expect(rows).toHaveLength(1)
    return rows[0]?.[0] ?? null
  }

  test('connections use the expected transports', () => {
    expect([http.transport, bolt.transport]).toStrictEqual(['http', 'bolt'])
  })

  test('integers above 2^53 are exact in results, parameters and stored properties', async () => {
    const big = 9007199254740993n
    expect(await single('RETURN 9007199254740993 AS v')).toBe(big)
    expect(await single('RETURN $v AS v', { v: big })).toBe(big)
    await http.run('CREATE (:BigCheck {via: "http", v: $v})', { v: big })
    await bolt.run('CREATE (:BigCheck {via: "bolt", v: $v})', { v: big })
    const { rows } = await both('MATCH (n:BigCheck) RETURN n.via AS via, n.v AS v ORDER BY via')
    expect(rows).toStrictEqual([
      ['bolt', big],
      ['http', big],
    ])
  })

  test('an integer outside 64 bits is refused before it is sent, the same way on both', async () => {
    for (const connection of [http, bolt]) {
      await expect(connection.run('RETURN $v', { v: 2n ** 63n })).rejects.toThrow(RangeError)
    }
  })

  test('BigInt is sent as Integer and Number as Float', async () => {
    const { rows } = await both('RETURN valueType($i) AS i, valueType($f) AS f, $f AS v', { i: 1n, f: 1 })
    expect(rows).toStrictEqual([['INTEGER NOT NULL', 'FLOAT NOT NULL', 1]])
  })

  test.each([
    ['NaN', NaN],
    ['Infinity', Infinity],
    ['-Infinity', -Infinity],
    ['-0', -0],
  ])('%s round-trips as a parameter and a stored property', async (name, v) => {
    // 1.0 / -0.0 is -Infinity, which shows that the sign of zero survived.
    const { rows } = await both('RETURN $v AS v, 1.0 / $v AS inverse', { v })
    expect(rows).toStrictEqual([[v, 1 / v]])
    await http.run('CREATE (:FloatCheck {name: $name, v: $v})', { name: `${name} http`, v })
    await bolt.run('CREATE (:FloatCheck {name: $name, v: $v})', { name: `${name} bolt`, v })
    const stored = await both('MATCH (n:FloatCheck) WHERE n.name STARTS WITH $prefix RETURN n.v', {
      prefix: `${name} `,
    })
    expect(stored.rows).toStrictEqual([[v], [v]])
  })

  test('temporal, duration and point literals read back identically', async () => {
    const { rows } = await both(`RETURN
      date('2024-01-02') AS d,
      time('03:04:05.120+01:00') AS t,
      localtime('03:04:05') AS lt,
      localdatetime('1969-12-31T23:59:59.000000001') AS ldt,
      datetime('2024-06-01T12:00:00.500-05:30') AS odt,
      datetime('2024-03-31T03:30:00.250+02:00[Europe/Paris]') AS zdt,
      duration({months: 14, days: 3, seconds: -1, nanoseconds: 500000000}) AS du,
      point({x: 1.5, y: -2.25}) AS p2,
      point({longitude: 1, latitude: 2, height: 3}) AS p3`)
    expect(rows[0]).toStrictEqual([
      new Temporal('Date', '2024-01-02'),
      new Temporal('Time', '03:04:05.12+01:00'),
      new Temporal('LocalTime', '03:04:05'),
      new Temporal('LocalDateTime', '1969-12-31T23:59:59.000000001'),
      new Temporal('OffsetDateTime', '2024-06-01T12:00:00.5-05:30'),
      new Temporal('ZonedDateTime', '2024-03-31T03:30:00.25+02:00[Europe/Paris]'),
      new Duration(14n, 3n, -1n, 500_000_000n),
      new Point(7203, [1.5, -2.25]),
      new Point(4979, [1, 2, 3]),
    ])
  })

  test.each([
    new Temporal('Date', '2024-01-02'),
    new Temporal('Time', '03:04:05.12+01:00'),
    new Temporal('LocalTime', '03:04:05'),
    new Temporal('LocalDateTime', '1969-12-31T23:59:59.000000001'),
    new Temporal('OffsetDateTime', '2024-06-01T12:00:00.5-05:30'),
    new Temporal('ZonedDateTime', '2024-03-31T03:30:00.25+02:00[Europe/Paris]'),
    new Temporal('OffsetDateTime', '2024-01-01T12:00:00+01:00:30'),
    new Temporal('Time', '12:00:00+01:00:30'),
    new Temporal('Date', '-0001-01-01'),
    new Temporal('Date', '+12345-01-01'),
    new Duration(0n, 0n, 0n, 1n),
    new Point(4326, [1.5, 2.5]),
  ])('a typed %o parameter keeps its type', async (value) => {
    const { rows } = await both('RETURN $v AS v, valueType($v) AS type', { v: value })
    expect(rows[0]?.[0]).toStrictEqual(value)
    expect(rows[0]?.[1]).not.toMatch(/^STRING/)
  })

  test('temporal text is the same on both transports, and reusable as a parameter', async () => {
    const { rows } = await both(`RETURN
      time('12:00') AS t,
      localtime('12:00') AS lt,
      localdatetime('2024-01-01T12:00') AS ldt,
      datetime({year: 2024, month: 1, day: 1, hour: 12, timezone: '+01:00:30'}) AS odt,
      date('-0001-01-01') AS bc,
      date('+12345-01-01') AS far`)
    expect(rows[0]).toStrictEqual([
      new Temporal('Time', '12:00:00Z'),
      new Temporal('LocalTime', '12:00:00'),
      new Temporal('LocalDateTime', '2024-01-01T12:00:00'),
      new Temporal('OffsetDateTime', '2024-01-01T12:00:00+01:00:30'),
      new Temporal('Date', '-0001-01-01'),
      new Temporal('Date', '+12345-01-01'),
    ])
    const values = rows[0] ?? []
    const parameters = Object.fromEntries(values.map((v, i) => [`p${i}`, v]))
    const statement = `RETURN ${values.map((_, i) => `$p${i}`).join(', ')}`
    const back = await both(statement, parameters)
    expect(back.rows[0]).toStrictEqual(values)
  })

  test('maps with driver marker keys stay maps', async () => {
    const { rows } = await both('RETURN {__isNode__: true} AS a, {__isDate__: true, x: 1} AS b')
    expect(rows[0]).toStrictEqual([{ __isNode__: true }, { __isDate__: true, x: 1n }])
  })

  test('a column named __proto__ keeps its value', async () => {
    expect(await both('RETURN 42 AS `__proto__`, 1 AS other')).toStrictEqual({
      fields: ['__proto__', 'other'],
      rows: [[42n, 1n]],
    })
  })

  test('UUIDs and vectors are typed over HTTP and strings over Bolt', async () => {
    const statement = "RETURN randomUUID() IS NOT NULL AS ok, uuid('6f9619ff-8b86-d011-b42d-00cf4fc964ff') AS u, vector([1.5, -2], 2, FLOAT32) AS v"
    const overHttp = await http.run(statement)
    const overBolt = await bolt.run(statement)
    expect(overHttp.rows[0]?.slice(1)).toStrictEqual([
      new Uuid('6f9619ff-8b86-d011-b42d-00cf4fc964ff'),
      new Vector('FLOAT32', [1.5, -2]),
    ])
    expect(overBolt.rows[0]?.[1]).toBe('6f9619ff-8b86-d011-b42d-00cf4fc964ff')
    expect(typeof overBolt.rows[0]?.[2]).toBe('string')
  })

  test('nodes, relationships and paths have the same identity on both transports', async () => {
    await http.run(`CREATE (a:Shape {name: 'a'}), (b:Shape:Extra {name: 'b'}),
      (a)-[:LINK {n: 1}]->(b), (a)-[:LINK {n: 2}]->(b), (b)-[:LINK {n: 3}]->(a), (a)-[:SELF]->(a)`)
    const { rows } = await both('MATCH p = (:Shape)-[r]->(:Shape) RETURN p, r ORDER BY r.n')
    expect(rows).toHaveLength(4)
    const { nodes, relationships } = collectEntities(rows)
    expect(nodes.size).toBe(2)
    expect(relationships.size).toBe(4)
    for (const row of rows) {
      const [path, relationship] = row
      expect(path).toBeInstanceOf(Path)
      expect(relationship).toBeInstanceOf(Relationship)
      if (!(path instanceof Path) || !(relationship instanceof Relationship)) continue
      expect(path.relationships[0]).toStrictEqual(relationship)
      expect(path.nodes[0]?.elementId).toBe(relationship.startElementId)
      expect(path.nodes[1]?.elementId).toBe(relationship.endElementId)
    }
    // Each returned entity is found again by its element ID.
    for (const node of nodes.values()) {
      expect(await single('MATCH (n) WHERE elementId(n) = $id RETURN n', { id: node.elementId })).toStrictEqual(node)
    }
  })

  test('a relationship-only result resolves its endpoints with one lookup', async () => {
    for (const connection of [http, bolt]) {
      const { rows } = await connection.run("MATCH (:Shape {name: 'a'})-[r:LINK]->() RETURN r")
      const lookups: string[][] = []
      const lookup = lookupNodes(connection)
      const graph = new Graph()
      const change = await graph.add(rows, {
        virtual: false,
        lookup: (ids) => {
          lookups.push([...ids])
          return lookup(ids)
        },
      })
      expect(lookups).toHaveLength(1)
      expect(change.unresolved).toBe(0)
      expect(change.addedRelationships).toHaveLength(2)
      expect(change.addedNodes.map((n) => n.node.properties['name'])).toStrictEqual(expect.arrayContaining(['a', 'b']))
      expect(change.addedNodes).toHaveLength(2)
    }
  })

  test('schema visualisation entities are virtual and never merged', async () => {
    const statement = 'CALL db.schema.visualization(false)'
    expect(isSchemaQuery(statement)).toBe(true)
    for (const connection of [http, bolt]) {
      const graph = new Graph()
      const lookup = lookupNodes(connection)
      const add = async () => graph.add((await connection.run(statement)).rows, { virtual: true, lookup })
      const first = await add()
      const second = await add()
      expect(first.addedNodes.length).toBeGreaterThan(0)
      expect(first.addedRelationships.length).toBeGreaterThan(0)
      expect(first.unresolved).toBe(0)
      expect([...first.addedNodes, ...first.addedRelationships].every((e) => e.virtual)).toBe(true)
      expect(second.addedNodes).toHaveLength(first.addedNodes.length)
    }
  })

  test('a map with a $type key is a map, beside a real node (#8)', async () => {
    const { rows } = await both("MATCH (n:Shape {name: 'a'}) RETURN {`$type`: 'Node', id: 'ordinary-map'} AS m, n")
    expect(rows[0]?.[0]).toStrictEqual({ $type: 'Node', id: 'ordinary-map' })
    expect(rows[0]?.[1]).toBeInstanceOf(Node)
    expect(collectEntities(rows).nodes.size).toBe(1)
  })

  test('typeName matches valueType()', async () => {
    const literals = [
      'true',
      '1',
      '1.5',
      "'text'",
      '[1, 2]',
      "[1, 'a']",
      "[1.5, true, 'a', 2]",
      '[]',
      '{a: 1}',
      "date('2026-12-07')",
      "time('12:00+01:00')",
      "localtime('12:00')",
      "localdatetime('2026-12-07T12:00')",
      "datetime('2026-12-07T12:00+01:00')",
      "duration('P1D')",
      'point({x: 1, y: 2})',
    ]
    for (const connection of [http, bolt]) {
      for (const literal of literals) {
        const { rows } = await connection.run(`RETURN ${literal} AS v, valueType(${literal}) AS t`)
        const [value = null, type = null] = rows[0] ?? []
        expect([literal, typeName(value)]).toStrictEqual([literal, typeof type === 'string' ? type.replaceAll(' NOT NULL', '') : type])
      }
    }
  })

  test('an empty result keeps its fields', async () => {
    expect(await both('MATCH (n:Absent) RETURN n.x AS x, n.y AS y')).toStrictEqual({ fields: ['x', 'y'], rows: [] })
  })

  test('invalid Cypher is a database error on both', async () => {
    const failure = (connection: Connection) =>
      connection.run('MATCH (n) RETRUN n').then(
        () => undefined,
        (e: unknown) => (e instanceof DatabaseError ? e.kind : 'not a DatabaseError'),
      )
    expect([await failure(http), await failure(bolt)]).toStrictEqual(['database', 'database'])
  })
})
