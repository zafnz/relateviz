import neo4j from 'neo4j-driver-lite'
import { expect, test } from 'vitest'
import { fromBolt } from './bolt.ts'
import { collectEntities } from './graph.ts'
import { fromHttp } from './http.ts'
import { Node, type Value } from './values.ts'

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
