import { describe, expect, test, vi } from 'vitest'
import { DatabaseError } from './connection.ts'
import { connectHttp, fromHttp, toHttp } from './http.ts'
import { Bytes, Duration, Node, Path, Point, Relationship, Temporal, Uuid, Vector } from './values.ts'

const t = (type: string, value: unknown) => ({ $type: type, _value: value })

describe('fromHttp', () => {
  test('keeps Integer and Float apart and exact', () => {
    expect(fromHttp(t('Integer', '9007199254740993'))).toBe(9007199254740993n)
    expect(fromHttp(t('Float', '1.0'))).toBe(1)
    expect(Object.is(fromHttp(t('Float', '-0.0')), -0)).toBe(true)
    expect(fromHttp(t('Float', 'NaN'))).toBeNaN()
    expect(fromHttp(t('Float', '-Infinity'))).toBe(-Infinity)
  })

  test('reads nodes, relationships and paths', () => {
    const a = t('Node', { _element_id: '4:x:n0', _labels: ['T'], _properties: { x: t('Integer', '1') } })
    const b = t('Node', { _element_id: '4:x:n1', _labels: [], _properties: {} })
    const r = t('Relationship', {
      _element_id: '5:x:r0',
      _type: 'R',
      _start_node_element_id: '4:x:n1',
      _end_node_element_id: '4:x:n0',
      _properties: {},
    })
    expect(fromHttp(a)).toStrictEqual(new Node('4:x:n0', ['T'], { x: 1n }))
    expect(fromHttp(t('Path', [a, r, b]))).toStrictEqual(
      new Path(
        [new Node('4:x:n0', ['T'], { x: 1n }), new Node('4:x:n1', [], {})],
        [new Relationship('5:x:r0', 'R', '4:x:n1', '4:x:n0', {})],
      ),
    )
  })

  test('reads typed values as the issue #15 evidence shows them', () => {
    expect(fromHttp(t('ZonedDateTime', '2024-03-31T03:30:00.25+02:00[Europe/Paris]'))).toStrictEqual(
      new Temporal('ZonedDateTime', '2024-03-31T03:30:00.25+02:00[Europe/Paris]'),
    )
    expect(fromHttp(t('Duration', 'PT0.000000001S'))).toStrictEqual(new Duration(0n, 0n, 0n, 1n))
    expect(fromHttp(t('Duration', 'P1Y2M3W4DT5H6M-7.5S'))).toStrictEqual(
      new Duration(14n, 25n, 5n * 3600n + 6n * 60n - 8n, 500_000_000n),
    )
    expect(fromHttp(t('Point', 'SRID=4979;POINT Z (1.5 -2.25 3)'))).toStrictEqual(new Point(4979, [1.5, -2.25, 3]))
    expect(fromHttp(t('UUID', '6f9619ff-8b86-d011-b42d-00cf4fc964ff'))).toStrictEqual(
      new Uuid('6f9619ff-8b86-d011-b42d-00cf4fc964ff'),
    )
    expect(fromHttp(t('Vector', { coordinatesType: 'FLOAT32', coordinates: ['1.5', '-2.0'] }))).toStrictEqual(
      new Vector('FLOAT32', [1.5, -2]),
    )
    expect(fromHttp(t('Vector', { coordinatesType: 'INT64', coordinates: ['9007199254740993'] }))).toStrictEqual(
      new Vector('INT64', [9007199254740993n]),
    )
  })

  test('refuses a value it does not recognise', () => {
    expect(() => fromHttp(t('Mystery', 1))).toThrow(DatabaseError)
    expect(() => fromHttp(t('Integer', 1))).toThrow(/Malformed/)
  })
})

describe('toHttp', () => {
  test('sends BigInt as Integer and Number as Float, as text', () => {
    expect(toHttp(1n)).toStrictEqual(t('Integer', '1'))
    expect(toHttp(1)).toStrictEqual(t('Float', '1.0'))
    expect(toHttp(-0)).toStrictEqual(t('Float', '-0.0'))
    expect(toHttp(NaN)).toStrictEqual(t('Float', 'NaN'))
    expect(toHttp([1n, { a: 'x' }])).toStrictEqual(t('List', [t('Integer', '1'), t('Map', { a: t('String', 'x') })]))
  })

  test('sends typed values with their type', () => {
    expect(toHttp(new Temporal('Date', '2024-01-02'))).toStrictEqual(t('Date', '2024-01-02'))
    expect(toHttp(new Duration(0n, 0n, -1n, 500_000_000n))).toStrictEqual(t('Duration', 'P0M0DT-0.5S'))
    expect(toHttp(new Point(7203, [1.5, -2.25]))).toStrictEqual(t('Point', 'SRID=7203;POINT (1.5 -2.25)'))
    expect(toHttp(new Bytes('AQI='))).toStrictEqual(t('Base64', 'AQI='))
  })
})

describe('connectHttp', () => {
  const settings = { url: 'http://db.test:7474/', user: 'u', password: 'p' }

  function reply(status: number, body: unknown) {
    return vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify(body), { status })))
  }

  test('posts typed parameters with basic authentication', async () => {
    const fetchFn = reply(200, { data: { fields: ['v'], values: [[t('Integer', '2')]] } })
    const result = await connectHttp(settings, fetchFn).run('RETURN $v + 1 AS v', { v: 1n })
    expect(result).toStrictEqual({ fields: ['v'], rows: [[2n]] })
    const [url, init] = fetchFn.mock.calls[0] ?? []
    expect(url).toBe('http://db.test:7474/db/neo4j/query/v2')
    expect(init?.headers).toMatchObject({
      'Content-Type': 'application/vnd.neo4j.query',
      Authorization: `Basic ${btoa('u:p')}`,
    })
    expect(typeof init?.body === 'string' ? JSON.parse(init.body) : undefined).toStrictEqual({ statement: 'RETURN $v + 1 AS v', parameters: { v: t('Integer', '1') } })
  })

  test('sends no credentials without a user', async () => {
    const fetchFn = reply(200, { data: { fields: [], values: [] } })
    await connectHttp({ ...settings, user: '' }, fetchFn).run('RETURN 1')
    expect(fetchFn.mock.calls[0]?.[1]?.headers).not.toHaveProperty('Authorization')
  })

  test('rejects an out-of-range integer before sending', async () => {
    const fetchFn = reply(200, {})
    await expect(connectHttp(settings, fetchFn).run('RETURN $v', { v: 2n ** 63n })).rejects.toThrow(RangeError)
    expect(fetchFn).not.toHaveBeenCalled()
  })

  test('classifies failures', async () => {
    const run = (fetchFn: typeof fetch) => connectHttp(settings, fetchFn).run('RETURN 1')
    await expect(run(reply(401, { errors: [{ code: 'Neo.ClientError.Security.Unauthorized', message: 'no' }] }))).rejects.toMatchObject({
      kind: 'auth',
      message: 'no',
    })
    await expect(run(reply(400, { errors: [{ code: '42000', message: 'Invalid input' }] }))).rejects.toMatchObject({
      kind: 'database',
      code: '42000',
    })
    await expect(run(() => Promise.reject(new TypeError('Failed to fetch')))).rejects.toMatchObject({ kind: 'transport' })
    await expect(run(reply(502, 'bad gateway'))).rejects.toMatchObject({ kind: 'transport' })
  })
})
