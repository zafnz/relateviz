import { nodeCaption } from '../core/appearance.ts'
import type { Graph, GraphNode, GraphRelationship } from '../core/graph.ts'
import { formatValue, typeName, type ValueMap } from '../core/values.ts'

interface Props {
  graph: Graph
  entry: GraphNode | GraphRelationship
  pinned: boolean
  onSelect: (key: string) => void
  onUnpin: () => void
}

/** The details of the selected node or relationship. Read-only in V2. */
export function Inspector({ graph, entry, pinned, onSelect, onUnpin }: Props) {
  const isNode = 'node' in entry
  const entity = isNode ? entry.node : entry.relationship
  const endpoint = (key: string) => {
    const node = graph.nodes.get(key)?.node
    return (
      <button type="button" className="link" onClick={() => onSelect(key)}>
        {node === undefined ? key : nodeCaption(node) || node.elementId}
      </button>
    )
  }
  return (
    <aside className="inspector" aria-label="Selected element">
      <h2>{isNode ? 'Node' : 'Relationship'}</h2>
      {entry.virtual && (
        <p className="note">Virtual: produced by a schema query, not stored in the database.</p>
      )}
      <dl>
        {isNode ? (
          <>
            <dt>Labels</dt>
            <dd>{entry.node.labels.length > 0 ? entry.node.labels.join(', ') : <em>none</em>}</dd>
          </>
        ) : (
          <>
            <dt>Type</dt>
            <dd>{entry.relationship.type}</dd>
            <dt>From</dt>
            <dd>{endpoint(entry.start)}</dd>
            <dt>To</dt>
            <dd>{endpoint(entry.end)}</dd>
          </>
        )}
        <dt>Element ID</dt>
        <dd>
          <code>{entity.elementId}</code>
        </dd>
      </dl>
      {isNode && pinned && (
        <p>
          Pinned in place.{' '}
          <button type="button" onClick={onUnpin}>
            Unpin
          </button>
        </p>
      )}
      <Properties properties={entity.properties} />
    </aside>
  )
}

function Properties({ properties }: { properties: ValueMap }) {
  const keys = Object.keys(properties).sort((a, b) => a.localeCompare(b))
  if (keys.length === 0) return <p className="hint">No properties.</p>
  return (
    <table className="properties">
      <thead>
        <tr>
          <th>Property</th>
          <th>Value</th>
          <th>Type</th>
        </tr>
      </thead>
      <tbody>
        {keys.map((key) => {
          const value = properties[key] ?? null
          return (
            <tr key={key}>
              <th scope="row">{key}</th>
              <td>{formatValue(value)}</td>
              <td className="type">{typeName(value)}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
