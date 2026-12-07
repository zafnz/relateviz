import { type KeyboardEvent, useMemo, useState } from 'react'
import { describeError, type QueryResult } from '../core/connection.ts'
import { Graph, type GraphChange, isSchemaQuery, lookupNodes } from '../core/graph.ts'
import { formatValue } from '../core/values.ts'
import type { Session } from './App.tsx'
import { GraphView } from './GraphView.tsx'

interface Props {
  session: Session
  onDisconnect: () => void
}

type Outcome =
  | { kind: 'result'; result: QueryResult; elapsedMs: number; change: GraphChange }
  | { kind: 'error'; message: string }

type ResultView = 'graph' | 'table'

export function QueryScreen({ session, onDisconnect }: Props) {
  const { connection, readOnly } = session
  const [statement, setStatement] = useState('MATCH (n) RETURN n LIMIT 25')
  const [running, setRunning] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | undefined>()
  const [resultView, setResultView] = useState<ResultView>('graph')
  const graph = useMemo(() => new Graph(), [])
  const lookup = useMemo(() => lookupNodes(connection), [connection])

  async function run() {
    if (running || statement.trim() === '') return
    setRunning(true)
    setOutcome(undefined)
    const started = performance.now()
    try {
      const result = await connection.run(statement)
      const elapsedMs = performance.now() - started
      // Each statement's result replaces the graph on show.
      const cleared = graph.clear()
      const added = await graph.add(result.rows, { virtual: isSchemaQuery(statement), lookup })
      const change = { ...added, removedNodes: cleared.removedNodes, removedRelationships: cleared.removedRelationships }
      setOutcome({ kind: 'result', result, elapsedMs, change })
    } catch (e) {
      setOutcome({ kind: 'error', message: describeError(e) })
    } finally {
      setRunning(false)
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      void run()
    }
  }

  return (
    <main className="workspace">
      <header className="status">
        <span>
          <code>{connection.target}</code> over {connection.transport.toUpperCase()}
          {readOnly !== undefined && <>, {readOnly ? 'read-only' : 'read-write'}</>}
        </span>
        <button type="button" onClick={onDisconnect}>
          Disconnect
        </button>
      </header>
      <section className="editor">
        <textarea
          aria-label="Cypher statement"
          value={statement}
          spellCheck={false}
          onChange={(e) => setStatement(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="actions">
          <button type="button" disabled={running} onClick={() => void run()}>
            {running ? 'Running…' : 'Run'}
          </button>
          <span className="hint">Ctrl+Enter or ⌘+Enter runs the statement.</span>
        </div>
      </section>
      {outcome?.kind === 'error' && (
        <p className="error" role="alert">
          {outcome.message}
        </p>
      )}
      {outcome?.kind === 'result' && (
        <Results
          {...outcome}
          graph={graph}
          view={graph.nodes.size > 0 ? resultView : 'table'}
          onView={setResultView}
        />
      )}
    </main>
  )
}

interface ResultsProps {
  result: QueryResult
  elapsedMs: number
  change: GraphChange
  graph: Graph
  view: ResultView
  onView: (view: ResultView) => void
}

function Results({ result, elapsedMs, change, graph, view, onView }: ResultsProps) {
  const rows = result.rows.length
  const hasGraph = graph.nodes.size > 0
  return (
    <section className="results">
      <div className="result-bar">
        <span className="hint">
          {rows} {rows === 1 ? 'row' : 'rows'} in {elapsedMs.toFixed(0)} ms
          {hasGraph && (
            <>
              {' '}
              · {graph.nodes.size} {graph.nodes.size === 1 ? 'node' : 'nodes'}, {graph.relationships.size}{' '}
              {graph.relationships.size === 1 ? 'relationship' : 'relationships'}
            </>
          )}
          {change.unresolved > 0 && (
            <>
              {' '}
              · {change.unresolved} not shown: an endpoint no longer exists
            </>
          )}
        </span>
        {hasGraph && (
          <span role="tablist" className="tabs">
            {(['graph', 'table'] as const).map((v) => (
              <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => onView(v)}>
                {v === 'graph' ? 'Graph' : 'Table'}
              </button>
            ))}
          </span>
        )}
      </div>
      {/* Kept mounted while the table shows, so the layout is not lost. */}
      {hasGraph && (
        <div hidden={view !== 'graph'}>
          <GraphView graph={graph} change={change} />
        </div>
      )}
      {view === 'table' && <ResultTable result={result} />}
    </section>
  )
}

function ResultTable({ result }: { result: QueryResult }) {
  return (
    <>
      {result.fields.length > 0 && (
        <table>
          <thead>
            <tr>
              {result.fields.map((field, i) => (
                <th key={i}>{field}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.rows.map((row, r) => (
              <tr key={r}>
                {row.map((value, c) => (
                  <td key={c}>{formatValue(value)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}
