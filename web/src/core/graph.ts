import type { Connection } from './connection.ts'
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

/**
 * Whether a statement is a schema query, whose nodes and relationships are
 * virtual (ADR-0011): `db.schema.visualization` or `SHOW … GRAPH TYPE … AS
 * GRAPH`. Recognised from the statement text, because a statement typed by
 * the user carries no other signal.
 */
export function isSchemaQuery(statement: string): boolean {
  return (
    /\bdb\s*\.\s*schema\s*\.\s*visualization\s*\(/i.test(statement) ||
    /\bSHOW\b[\s\S]*\bGRAPH\s+TYPE\b[\s\S]*\bAS\s+GRAPH\b/i.test(statement)
  )
}

/** Finds stored nodes by element ID; IDs that name no node are left out. */
export type NodeLookup = (elementIds: readonly string[]) => Promise<Node[]>

/** A node lookup through a connection: one statement for all the IDs. */
export function lookupNodes(connection: Connection): NodeLookup {
  return async (elementIds) => {
    const { rows } = await connection.run('MATCH (n) WHERE elementId(n) IN $ids RETURN n', {
      ids: [...elementIds],
    })
    return rows.map((row) => row[0]).filter((value) => value instanceof Node)
  }
}

export interface GraphNode {
  /** Unique in the graph; see `Graph`. */
  readonly key: string
  readonly node: Node
  readonly virtual: boolean
}

export interface GraphRelationship {
  readonly key: string
  readonly relationship: Relationship
  readonly virtual: boolean
  /** The keys of the start and end nodes, which are always in the graph. */
  readonly start: string
  readonly end: string
}

/** What one call changed, for a view to apply incrementally. */
export interface GraphChange {
  addedNodes: GraphNode[]
  addedRelationships: GraphRelationship[]
  removedNodes: string[]
  removedRelationships: string[]
  /** Relationships left out because an endpoint could not be found. */
  unresolved: number
}

const noChange = (): GraphChange => ({
  addedNodes: [],
  addedRelationships: [],
  removedNodes: [],
  removedRelationships: [],
  unresolved: 0,
})

/**
 * The nodes and relationships on show, gathered from any number of results
 * (ADR-0011).
 *
 * Stored entities are merged by kind and element ID. Virtual entities are
 * keyed by the result they came from as well, so they never merge with
 * stored entities or with virtual entities from another result. Every
 * relationship's endpoints are in the graph: missing stored endpoints are
 * looked up by ID, and a relationship whose endpoint cannot be found is left
 * out rather than given a placeholder.
 */
export class Graph {
  readonly nodes = new Map<string, GraphNode>()
  readonly relationships = new Map<string, GraphRelationship>()
  #virtualResults = 0

  /**
   * Add the entities in a result. `lookup` finds stored endpoints that are
   * neither in the result nor already in the graph; it is called at most
   * once, and not at all for a virtual result.
   */
  async add(
    rows: readonly Value[][],
    { virtual, lookup }: { virtual: boolean; lookup: NodeLookup },
  ): Promise<GraphChange> {
    const { nodes, relationships } = collectEntities(rows)
    const prefix = virtual ? `v${++this.#virtualResults}:` : ''
    const nodeKey = (id: string) => `${prefix}n:${id}`

    if (!virtual) {
      const missing = new Set<string>()
      for (const r of relationships.values()) {
        for (const id of [r.startElementId, r.endElementId]) {
          if (!nodes.has(id) && !this.nodes.has(nodeKey(id))) missing.add(id)
        }
      }
      if (missing.size > 0) {
        for (const node of await lookup([...missing])) nodes.set(node.elementId, node)
      }
    }

    const change = noChange()
    for (const node of nodes.values()) {
      const key = nodeKey(node.elementId)
      const entry = { key, node, virtual }
      if (!this.nodes.has(key)) change.addedNodes.push(entry)
      // A stored node seen again replaces the earlier copy, which may be older.
      this.nodes.set(key, entry)
    }
    for (const relationship of relationships.values()) {
      const key = `${prefix}r:${relationship.elementId}`
      const start = nodeKey(relationship.startElementId)
      const end = nodeKey(relationship.endElementId)
      if (!this.nodes.has(start) || !this.nodes.has(end)) {
        change.unresolved++
        continue
      }
      const entry = { key, relationship, virtual, start, end }
      if (!this.relationships.has(key)) change.addedRelationships.push(entry)
      this.relationships.set(key, entry)
    }
    return change
  }

  /** Remove nodes from the graph, with their relationships. */
  remove(nodeKeys: Iterable<string>): GraphChange {
    const change = noChange()
    const gone = new Set<string>()
    for (const key of nodeKeys) {
      if (this.nodes.delete(key)) {
        gone.add(key)
        change.removedNodes.push(key)
      }
    }
    for (const [key, r] of this.relationships) {
      if (gone.has(r.start) || gone.has(r.end)) {
        this.relationships.delete(key)
        change.removedRelationships.push(key)
      }
    }
    return change
  }

  /** Remove everything. */
  clear(): GraphChange {
    return this.remove([...this.nodes.keys()])
  }
}
