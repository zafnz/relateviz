import { type Connection, type ConnectionSettings, DatabaseError, transportFor } from './connection.ts'
import { connectHttp } from './http.ts'

/**
 * Connect with the transport the URL names. An HTTP connection is checked
 * with one statement, because HTTP has no connection to open.
 */
export async function connect(settings: ConnectionSettings): Promise<Connection> {
  switch (transportFor(settings.url)) {
    case 'bolt': {
      // The driver is loaded only when Bolt is used; it is most of the bundle.
      const { connectBolt } = await import('./bolt.ts')
      return connectBolt(settings)
    }
    case 'http': {
      const connection = connectHttp(settings)
      await connection.run('RETURN 1')
      return connection
    }
    default:
      throw new DatabaseError(
        'transport',
        'Enter a URL starting with http://, https://, bolt:// or neo4j://',
      )
  }
}
