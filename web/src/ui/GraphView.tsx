import { useEffect, useRef } from 'react'
import type { Graph, GraphChange } from '../core/graph.ts'
import { createGraphRenderer, type GraphRenderer } from './graphRenderer.ts'

interface Props {
  graph: Graph
  /** The latest change to `graph`, applied when it changes. */
  change: GraphChange | undefined
}

/** The interactive graph: pan, zoom, and drag a node to pin it. */
export function GraphView({ graph, change }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const renderer = useRef<GraphRenderer | undefined>(undefined)

  useEffect(() => {
    if (container.current === null) return undefined
    const created = createGraphRenderer(container.current, graph)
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

  return <div ref={container} className="graph" aria-label="Graph of the result" />
}
