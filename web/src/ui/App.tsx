import { describeHost } from '../core/host.ts'

export function App() {
  const host = describeHost(window.location)
  return (
    <main className="shell">
      <h1>RelateViz</h1>
      <p>The application shell is running. Database connections are not available yet.</p>
      <dl>
        <dt>Served from</dt>
        <dd>
          <code>{host.url}</code>
        </dd>
      </dl>
    </main>
  )
}
