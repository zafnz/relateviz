import { useEffect, useState } from 'react'
import type { Connection } from '../core/connection.ts'
import { detectHost, type Host } from '../core/host.ts'
import { ConnectScreen } from './ConnectScreen.tsx'
import { QueryScreen } from './QueryScreen.tsx'

/** A live connection and what the status bar shows about it. */
export interface Session {
  connection: Connection
  /** The local database's access mode; unknown for a direct connection. */
  readOnly: boolean | undefined
}

export function App() {
  const [host, setHost] = useState<Host | undefined>()
  const [session, setSession] = useState<Session | undefined>()
  // A local database is connected automatically once, not after a disconnect.
  const [autoConnect, setAutoConnect] = useState(true)

  useEffect(() => {
    void detectHost().then(setHost)
  }, [])

  if (host === undefined) {
    return <main className="shell">Starting…</main>
  }
  if (session === undefined) {
    return <ConnectScreen host={host} autoConnect={autoConnect} onConnected={setSession} />
  }
  return (
    <QueryScreen
      session={session}
      onDisconnect={() => {
        void session.connection.close()
        setAutoConnect(false)
        setSession(undefined)
      }}
    />
  )
}
