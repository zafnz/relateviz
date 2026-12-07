import neo4j from 'neo4j-driver-lite'
import { describe, expect, test } from 'vitest'
import { fromBolt } from './bolt.ts'
import { collectEntities, Graph, isSchemaQuery, type NodeLookup } from './graph.ts'
import { fromHttp } from './http.ts'
import { Node, Path, Relationship, type Value } from './values.ts'

// Issue #8: `RETURN {`$type`: 'Node', id: 'ordinary-map'} AS metadata, n`,
// as each transport delivers it.
const httpRow = [
  {
    $type: 'Map',
    _value: { $type: { $type: 'String', _value: 'Node' }, id: { $type: 'String', _value: 'ordinary-map' } },
  },
  { $type: 'Node', _value: { _element_id: '4:x:n0', _labels: ['T'], _properties: {} } },
].map(fromHttp)
const boltRow = [
  { $type: 'Node', id: 'ordinary-map' },
  new neo4j.types.Node(neo4j.int(0), ['T'], {}, '4:x:n0'),
].map(fromBolt)

test.each([
  ['HTTP', httpRow],
  ['Bolt', boltRow],
])('an ordinary map with a $type key is not a node (%s)', (_, row: Value[]) => {
  expect(row[0]).toStrictEqual({ $type: 'Node', id: 'ordinary-map' })
  const { nodes, relationships } = collectEntities([row])
  expect([...nodes.keys()]).toStrictEqual(['4:x:n0'])
  expect(nodes.get('4:x:n0')).toStrictEqual(new Node('4:x:n0', ['T'], {}))
  expect(relationships.size).toBe(0)
})

test('collects entities nested in lists and maps, once each', () => {
  const n = new Node('n1', [], {})
  const { nodes } = collectEntities([[n, [n, { inner: [n] }], { $type: 'Node' }]])
  expect(nodes.size).toBe(1)
})

describe('Graph', () => {
  const a = new Node('a', ['Person'], { name: 'Alice' })
  const b = new Node('b', ['Person'], { name: 'Bob' })
  const ab = new Relationship('r1', 'KNOWS', 'a', 'b', {})
  const ba = new Relationship('r2', 'KNOWS', 'b', 'a', {})
  const aa = new Relationship('r3', 'LIKES', 'a', 'a', {})

  /** A lookup that records its calls and finds only `known`. */
  function fakeLookup(known: Node[]) {
    const calls: string[][] = []
    const lookup: NodeLookup = (ids) => {
      calls.push([...ids])
      return Promise.resolve(known.filter((n) => ids.includes(n.elementId)))
    }
    return { calls, lookup }
  }
  const stored = { virtual: false, lookup: fakeLookup([]).lookup }

  test('merges stored entities across results by element ID', async () => {
    const graph = new Graph()
    const first = await graph.add([[a, ab, b]], stored)
    expect(first.addedNodes.map((n) => n.key)).toStrictEqual(['n:a', 'n:b'])
    expect(first.addedRelationships.map((r) => r.key)).toStrictEqual(['r:r1'])
    const second = await graph.add([[new Path([a, b, a], [ab, ba]), aa]], stored)
    expect(second.addedNodes).toStrictEqual([])
    expect(second.addedRelationships.map((r) => [r.key, r.start, r.end])).toStrictEqual([
      ['r:r2', 'n:b', 'n:a'],
      ['r:r3', 'n:a', 'n:a'],
    ])
    expect([graph.nodes.size, graph.relationships.size]).toStrictEqual([2, 3])
  })

  test('a node seen again replaces the earlier copy', async () => {
    const graph = new Graph()
    await graph.add([[a]], stored)
    const renamed = new Node('a', ['Person'], { name: 'Alicia' })
    await graph.add([[renamed]], stored)
    expect(graph.nodes.get('n:a')?.node).toBe(renamed)
  })

  test('fetches missing endpoints with one lookup and invents no placeholder', async () => {
    const graph = new Graph()
    await graph.add([[a]], stored)
    const c = new Node('c', [], {})
    const { calls, lookup } = fakeLookup([b, c])
    const bc = new Relationship('r4', 'KNOWS', 'b', 'c', {})
    const bGone = new Relationship('r5', 'KNOWS', 'a', 'gone', {})
    const change = await graph.add([[ab], [bc], [bGone]], { virtual: false, lookup })
    expect(calls).toStrictEqual([['b', 'c', 'gone']])
    expect(change.addedNodes.map((n) => n.key)).toStrictEqual(['n:b', 'n:c'])
    expect(change.addedRelationships.map((r) => r.key)).toStrictEqual(['r:r1', 'r:r4'])
    expect(change.unresolved).toBe(1)
    expect(graph.nodes.has('n:gone')).toBe(false)
  })

  test('does not look anything up when every endpoint is known', async () => {
    const { calls, lookup } = fakeLookup([])
    await new Graph().add([[a, b, ab, aa]], { virtual: false, lookup })
    expect(calls).toStrictEqual([])
  })

  test('keeps virtual entities apart from stored ones and from other results', async () => {
    const graph = new Graph()
    const { calls, lookup } = fakeLookup([a, b])
    await graph.add([[a, b, ab]], stored)
    const first = await graph.add([[a, b, ab]], { virtual: true, lookup })
    const second = await graph.add([[a, b, ab]], { virtual: true, lookup })
    expect(first.addedNodes.map((n) => [n.key, n.virtual])).toStrictEqual([
      ['v1:n:a', true],
      ['v1:n:b', true],
    ])
    expect(second.addedRelationships.map((r) => [r.key, r.start, r.end])).toStrictEqual([
      ['v2:r:r1', 'v2:n:a', 'v2:n:b'],
    ])
    expect([graph.nodes.size, graph.relationships.size]).toStrictEqual([6, 3])
    expect(graph.nodes.get('n:a')?.virtual).toBe(false)
    // A virtual relationship's endpoints come only from its own result.
    expect((await graph.add([[ba]], { virtual: true, lookup })).unresolved).toBe(1)
    expect(calls).toStrictEqual([])
  })

  test('removing nodes removes their relationships', async () => {
    const graph = new Graph()
    await graph.add([[a, b, ab, ba, aa]], stored)
    const change = graph.remove(['n:b', 'n:missing'])
    expect(change.removedNodes).toStrictEqual(['n:b'])
    expect(change.removedRelationships).toStrictEqual(['r:r1', 'r:r2'])
    expect([...graph.relationships.keys()]).toStrictEqual(['r:r3'])
    expect(graph.clear().removedNodes).toStrictEqual(['n:a'])
    expect(graph.relationships.size).toBe(0)
  })
})

test.each([
  ['CALL db.schema.visualization()', true],
  ['call db.schema.visualization(false) YIELD nodes RETURN nodes', true],
  ['SHOW CURRENT GRAPH TYPE AS GRAPH', true],
  ['show current graph type\nas graph', true],
  ['SHOW CURRENT GRAPH TYPE', false],
  ['MATCH (n) RETURN n', false],
  ["RETURN 'db.schema' AS s", false],
])('isSchemaQuery(%j) is %s', (statement, expected) => {
  expect(isSchemaQuery(statement)).toBe(expected)
})
