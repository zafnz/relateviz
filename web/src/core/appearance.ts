/**
 * The default appearance of the graph view, independent of the renderer
 * that draws it (ADR-0023): colours, captions, and the geometry that keeps
 * parallel relationships and self-loops apart.
 */
import type { GraphRelationship } from './graph.ts'
import { formatValue, type Node } from './values.ts'

const PALETTE = [
  '#4c8eda',
  '#f79767',
  '#57c7e3',
  '#8dcc93',
  '#c990c0',
  '#f16667',
  '#d9c8ae',
  '#ffc454',
  '#569480',
  '#da7194',
  '#848484',
  '#ecb5c9',
]

/** A colour for a label, the same for that label throughout a session. */
export function labelColour(label: string): string {
  let hash = 0
  for (const char of label) hash = (Math.imul(hash, 31) + (char.codePointAt(0) ?? 0)) | 0
  return PALETTE[Math.abs(hash) % PALETTE.length] ?? '#848484'
}

/** Properties tried in turn for a node's caption. */
const CAPTION_KEYS = ['name', 'title', 'caption', 'label', 'displayName', 'id', 'key', 'code']
const CAPTION_LENGTH = 24

/**
 * A short caption for a node: the first of the usual naming properties that
 * holds a string or number, otherwise its first label.
 */
export function nodeCaption(node: Node): string {
  for (const key of CAPTION_KEYS) {
    const value = node.properties[key]
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') {
      const text = formatValue(value)
      return text.length > CAPTION_LENGTH ? `${text.slice(0, CAPTION_LENGTH - 1).trimEnd()}…` : text
    }
  }
  return node.labels[0] ?? ''
}

/** How far apart neighbouring parallel relationships bend. */
const PARALLEL_SPREAD = 0.3

/**
 * The curvature of each relationship between two different nodes, so that
 * all the relationships between one pair, in either direction, fan out on
 * both sides of the straight line. Positive values bend to the left of the
 * start-to-end direction. Self-loops are not included.
 */
export function curvatures(relationships: Iterable<GraphRelationship>): Map<string, number> {
  const pairs = new Map<string, GraphRelationship[]>()
  for (const r of relationships) {
    if (r.start === r.end) continue
    const pair = r.start < r.end ? `${r.start}\n${r.end}` : `${r.end}\n${r.start}`
    const list = pairs.get(pair) ?? []
    list.push(r)
    pairs.set(pair, list)
  }
  const result = new Map<string, number>()
  for (const list of pairs.values()) {
    list.forEach((r, i) => {
      const c = (i - (list.length - 1) / 2) * PARALLEL_SPREAD
      // A relationship in the other direction bends the other way for the
      // same value, so its sign is flipped to keep the fan in order.
      result.set(r.key, r.start < r.end ? c : -c)
    })
  }
  return result
}

/** Each self-loop's position among the loops on its node, from 0. */
export function loopIndices(relationships: Iterable<GraphRelationship>): Map<string, number> {
  const perNode = new Map<string, number>()
  const result = new Map<string, number>()
  for (const r of relationships) {
    if (r.start !== r.end) continue
    const i = perNode.get(r.start) ?? 0
    result.set(r.key, i)
    perNode.set(r.start, i + 1)
  }
  return result
}

/**
 * The direction, in radians, in the middle of the widest gap between the
 * given directions: where a self-loop least overlaps the node's other
 * relationships. Straight up when there are none.
 */
export function freeDirection(directions: readonly number[]): number {
  if (directions.length === 0) return -Math.PI / 2
  const sorted = directions.map((d) => ((d % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)).sort((a, b) => a - b)
  let best = { gap: -1, middle: 0 }
  sorted.forEach((d, i) => {
    const next = i + 1 < sorted.length ? (sorted[i + 1] ?? d) : (sorted[0] ?? d) + 2 * Math.PI
    const gap = next - d
    if (gap > best.gap) best = { gap, middle: d + gap / 2 }
  })
  return best.middle
}
