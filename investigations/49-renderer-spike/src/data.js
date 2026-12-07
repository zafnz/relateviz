// Synthetic graphs shared by every adapter. A node is
// { id, labels, caption }; a relationship is { id, type, start, end }.

export function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const LABELS = ['Person', 'Company', 'City', 'Product', 'Event', 'Employee']
export const TYPES = ['KNOWS', 'WORKS_AT', 'LIVES_IN', 'BOUGHT', 'ATTENDED', 'LIKES']

// The topology cases from the V2 wishlist: parallel and opposing
// relationships, self-loops, multiple labels, an isolated node and a
// disconnected component.
export function fixture() {
  const n = (id, labels, caption) => ({ id, labels, caption })
  const r = (id, type, start, end) => ({ id, type, start, end })
  return {
    nodes: [
      n('a', ['Person'], 'Alice'),
      n('b', ['Person'], 'Bob'),
      n('c', ['Person', 'Employee'], 'Carol'),
      n('d', ['Company'], 'Acme'),
      n('e', ['City'], 'Lonely'),
      n('f', ['Product'], 'Widget'),
      n('g', ['Product'], 'Gadget'),
    ],
    rels: [
      r('ab1', 'KNOWS', 'a', 'b'),
      r('ab2', 'KNOWS', 'a', 'b'),
      r('ab3', 'WORKS_WITH', 'a', 'b'),
      r('ba1', 'KNOWS', 'b', 'a'),
      r('cc1', 'LIKES', 'c', 'c'),
      r('cc2', 'MANAGES', 'c', 'c'),
      r('cd1', 'WORKS_AT', 'c', 'd'),
      r('bc1', 'KNOWS', 'b', 'c'),
      r('fg1', 'SIMILAR', 'f', 'g'),
    ],
  }
}

// A connected random graph with preferential attachment, about 2% parallel
// relationships and 1% self-loops.
export function random(nodes, rels, seed = 1, prefix = 'n') {
  const rand = rng(seed)
  const out = { nodes: [], rels: [] }
  const ends = []
  const pick = () => ends[Math.floor(rand() * ends.length)]
  for (let i = 0; i < nodes; i++) {
    const id = `${prefix}${i}`
    const labels = [LABELS[Math.floor(rand() * 5)]]
    if (rand() < 0.1) labels.push('Employee')
    out.nodes.push({ id, labels, caption: `${labels[0]} ${i}` })
    if (i > 0) {
      const target = pick() ?? `${prefix}0`
      out.rels.push({ id: `${prefix}r${out.rels.length}`, type: TYPES[Math.floor(rand() * 6)], start: id, end: target })
      ends.push(target)
    }
    ends.push(id)
  }
  while (out.rels.length < rels) {
    const roll = rand()
    const prev = out.rels[Math.floor(rand() * out.rels.length)]
    let start, end
    if (roll < 0.02) [start, end] = [prev.start, prev.end]
    else if (roll < 0.03) start = end = pick()
    else [start, end] = [pick(), pick()]
    out.rels.push({ id: `${prefix}r${out.rels.length}`, type: TYPES[Math.floor(rand() * 6)], start, end })
  }
  return out
}

// `count` new nodes, each attached to one or two existing nodes, as a
// neighbour expansion would add them.
export function growth(existingIds, count, seed = 2, prefix = 'g') {
  const rand = rng(seed)
  const out = { nodes: [], rels: [] }
  for (let i = 0; i < count; i++) {
    const id = `${prefix}${i}`
    out.nodes.push({ id, labels: ['Event'], caption: `Event ${i}` })
    const links = rand() < 0.3 ? 2 : 1
    for (let k = 0; k < links; k++) {
      const target = existingIds[Math.floor(rand() * existingIds.length)]
      out.rels.push({ id: `${prefix}r${out.rels.length}`, type: 'ATTENDED', start: target, end: id })
    }
  }
  return out
}

export const COLOURS = {
  Person: '#4C8EDA',
  Company: '#F79767',
  City: '#57C7E3',
  Product: '#8DCC93',
  Event: '#C990C0',
  Employee: '#F16667',
}
