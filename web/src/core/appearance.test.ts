import { expect, test } from 'vitest'
import { curvatures, freeDirection, labelColour, loopIndices, nodeCaption } from './appearance.ts'
import type { GraphRelationship } from './graph.ts'
import { Node, Relationship } from './values.ts'

const rel = (key: string, start: string, end: string): GraphRelationship => ({
  key,
  relationship: new Relationship(key, 'T', start, end, {}),
  virtual: false,
  start,
  end,
})

test('a label always gets the same colour', () => {
  expect(labelColour('Person')).toBe(labelColour('Person'))
  expect(labelColour('Person')).toMatch(/^#[0-9a-f]{6}$/)
})

test.each([
  [{ name: 'Alice', id: 7 }, ['Person'], 'Alice'],
  [{ id: 7.5 }, ['Person'], '7.5'],
  [{ name: ['not', 'a', 'scalar'], title: 'Boss' }, [], 'Boss'],
  [{ other: 'x' }, ['Person', 'Employee'], 'Person'],
  [{}, [], ''],
  [{ name: 'A name that is far too long to show under a node' }, [], 'A name that is far too…'],
])('caption of %j with labels %j is %j', (properties, labels, caption) => {
  expect(nodeCaption(new Node('n', labels, properties))).toBe(caption)
})

test('parallel and opposing relationships fan out on both sides, in order', () => {
  const c = curvatures([rel('r1', 'a', 'b'), rel('r2', 'a', 'b'), rel('r3', 'b', 'a'), rel('loop', 'a', 'a')])
  // Relative to a→b: r1 bends one way, r2 is straight, r3 bends the other.
  // r3 runs b→a, so its sign is flipped to bend the same absolute way.
  expect([c.get('r1'), c.get('r2'), c.get('r3')]).toStrictEqual([-0.3, 0, -0.3])
  expect(c.has('loop')).toBe(false)
  expect(curvatures([rel('one', 'a', 'b')]).get('one')).toBe(0)
})

test('loops on a node are numbered in turn', () => {
  const i = loopIndices([rel('l1', 'a', 'a'), rel('x', 'a', 'b'), rel('l2', 'a', 'a'), rel('l3', 'b', 'b')])
  expect([...i]).toStrictEqual([
    ['l1', 0],
    ['l2', 1],
    ['l3', 0],
  ])
})

test.each([
  [[], -Math.PI / 2],
  [[0], Math.PI],
  [[0, Math.PI / 2], (5 * Math.PI) / 4],
  [[-Math.PI / 2, Math.PI / 2, Math.PI], 0],
])('the free direction between %j is the middle of the widest gap', (directions, expected) => {
  const actual = freeDirection(directions)
  // Compare as directions, whatever multiple of a full turn separates them.
  expect([Math.cos(actual), Math.sin(actual)]).toStrictEqual([
    expect.closeTo(Math.cos(expected)),
    expect.closeTo(Math.sin(expected)),
  ])
})

test('an integer caption is exact', () => {
  expect(nodeCaption(new Node('n', [], { id: 9007199254740993n }))).toBe('9007199254740993')
})
