import { useEffect, useRef, useState } from 'react'
import type { Graph, GraphChange } from '../core/graph.ts'
import { createGraphRenderer, type GraphRenderer } from './graphRenderer.ts'
import { Inspector } from './Inspector.tsx'

interface Props {
  graph: Graph
  /** The latest change to `graph`, applied when it changes. */
  change: GraphChange | undefined
}

/**
 * The interactive graph and the inspector for its selected element. Click
 * to select, drag a node to pin it, right-click a node to unpin it.
 */
export function GraphView({ graph, change }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const renderer = useRef<GraphRenderer | undefined>(undefined)
  const [selected, setSelected] = useState<string | undefined>()
  const [pinned, setPinned] = useState<ReadonlySet<string>>(new Set())

  useEffect(() => {
    if (container.current === null) return undefined
    const created = createGraphRenderer(container.current, graph, {
      onSelect: setSelected,
      onPinChange: setPinned,
    })
    renderer.current = created
    return () => {
      created.destroy()
      renderer.current = undefined
    }
  }, [graph])

  useEffect(() => {
    if (change === undefined) return undefined
    renderer.current?.apply(change)
    renderer.current?.fit()
    return undefined
  }, [change])

  useEffect(() => {
    renderer.current?.select(selected)
  }, [selected])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelected(undefined)
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [])

  // A selection whose element has left the graph shows nothing.
  const entry = selected === undefined ? undefined : (graph.nodes.get(selected) ?? graph.relationships.get(selected))
  return (
    <div className="graph-area">
      <div ref={container} className="graph" aria-label="Graph of the result" />
      {entry !== undefined && (
        <Inspector
          graph={graph}
          entry={entry}
          pinned={pinned.has(entry.key)}
          onSelect={setSelected}
          onUnpin={() => renderer.current?.unpin(entry.key)}
        />
      )}
    </div>
  )
}
