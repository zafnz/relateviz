import { type KeyboardEvent, useState } from 'react'
import { describeError, type QueryResult } from '../core/connection.ts'
import { formatValue } from '../core/values.ts'
import type { Session } from './App.tsx'

interface Props {
  session: Session
  onDisconnect: () => void
}

type Outcome =
  | { kind: 'result'; result: QueryResult; elapsedMs: number }
  | { kind: 'error'; message: string }

export function QueryScreen({ session, onDisconnect }: Props) {
  const { connection, readOnly } = session
  const [statement, setStatement] = useState('MATCH (n) RETURN n LIMIT 25')
  const [running, setRunning] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | undefined>()

  async function run() {
    if (running || statement.trim() === '') return
    setRunning(true)
    setOutcome(undefined)
    const started = performance.now()
    try {
      const result = await connection.run(statement)
      setOutcome({ kind: 'result', result, elapsedMs: performance.now() - started })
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
      {outcome?.kind === 'result' && <ResultTable {...outcome} />}
    </main>
  )
}

function ResultTable({ result, elapsedMs }: { result: QueryResult; elapsedMs: number }) {
  const rows = result.rows.length
  return (
    <section className="results">
      <p className="hint">
        {rows} {rows === 1 ? 'row' : 'rows'} in {elapsedMs.toFixed(0)} ms
      </p>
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
    </section>
  )
}
