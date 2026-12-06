import { type FormEvent, useEffect, useRef, useState } from 'react'
import { connect } from '../core/connect.ts'
import { describeError, embeddedUrls, type Transport } from '../core/connection.ts'
import type { Host } from '../core/host.ts'
import type { Session } from './App.tsx'

interface Props {
  host: Host
  /** Connect to the host's local database without waiting for the user. */
  autoConnect: boolean
  onConnected: (session: Session) => void
}

export function ConnectScreen({ host, autoConnect, onConnected }: Props) {
  const local = host.kind === 'native' ? host.database : null
  const [url, setUrl] = useState(host.kind === 'native' ? (host.url ?? '') : '')
  const [user, setUser] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const started = useRef(false)

  async function attempt(target: string, readOnly: boolean | undefined, credentials = { user, password }) {
    setBusy(true)
    setError(undefined)
    try {
      const connection = await connect({ url: target, ...credentials })
      onConnected({ connection, readOnly })
    } catch (e) {
      setError(describeError(e))
      setBusy(false)
    }
  }

  function connectLocal(transport: Transport) {
    if (local === null) return
    const urls = embeddedUrls(window.location)
    void attempt(urls[transport], local.readOnly, { user: '', password: '' })
  }

  useEffect(() => {
    // Guards against React running the effect twice in development.
    if (autoConnect && local !== null && !started.current) {
      started.current = true
      connectLocal('http')
    }
  })

  function submit(event: FormEvent) {
    event.preventDefault()
    void attempt(url, undefined)
  }

  return (
    <main className="shell">
      <h1>RelateViz</h1>
      {local !== null && (
        <section>
          <h2>Local database</h2>
          <p>
            <code>{local.name}</code>, {local.readOnly ? 'read-only' : 'read-write'}
          </p>
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => connectLocal('http')}>
              Connect over HTTP
            </button>
            <button type="button" disabled={busy} onClick={() => connectLocal('bolt')}>
              Connect over Bolt
            </button>
          </div>
        </section>
      )}
      <section>
        <h2>{local === null ? 'Connect to a database' : 'Or connect to another database'}</h2>
        <form className="connect" onSubmit={submit}>
          <label>
            URL
            <input
              type="text"
              value={url}
              placeholder="http://localhost:7474 or bolt://localhost:7687"
              onChange={(e) => setUrl(e.target.value)}
              required
            />
          </label>
          <label>
            User
            <input type="text" value={user} autoComplete="username" onChange={(e) => setUser(e.target.value)} />
          </label>
          <label>
            Password
            <input
              type="password"
              value={password}
              autoComplete="current-password"
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <div className="actions">
            <button type="submit" disabled={busy}>
              Connect
            </button>
          </div>
        </form>
        <p className="hint">Leave the user empty for a server without authentication.</p>
      </section>
      {busy && <p>Connecting…</p>}
      {error !== undefined && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </main>
  )
}
