import { isMap, Node, Path, Relationship, type Value } from './values.ts'

/** The distinct nodes and relationships in a result, keyed by element ID. */
export interface Entities {
  nodes: Map<string, Node>
  relationships: Map<string, Relationship>
}

/**
 * Collect every node and relationship in `rows`, wherever it appears,
 * including inside lists, maps and paths (ADR-0011). A map is only ever a
 * container, whatever keys it has.
 */
export function collectEntities(rows: readonly Value[][]): Entities {
  const entities: Entities = { nodes: new Map(), relationships: new Map() }
  const visit = (value: Value): void => {
    if (value instanceof Node) {
      entities.nodes.set(value.elementId, value)
    } else if (value instanceof Relationship) {
      entities.relationships.set(value.elementId, value)
    } else if (value instanceof Path) {
      value.nodes.forEach(visit)
      value.relationships.forEach(visit)
    } else if (Array.isArray(value)) {
      value.forEach(visit)
    } else if (isMap(value)) {
      Object.values(value).forEach(visit)
    }
  }
  rows.forEach((row) => row.forEach(visit))
  return entities
}
