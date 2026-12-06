import { expect, test } from 'vitest'
import { DatabaseError, describeError, embeddedUrls, transportFor } from './connection.ts'

test('transportFor reads the URL scheme', () => {
  expect(transportFor('http://localhost:7474')).toBe('http')
  expect(transportFor(' HTTPS://db.example ')).toBe('http')
  expect(transportFor('bolt://localhost:7687')).toBe('bolt')
  expect(transportFor('neo4j+s://db.example')).toBe('bolt')
  expect(transportFor('ftp://x')).toBeUndefined()
  expect(transportFor('localhost:7687')).toBeUndefined()
})

test('embeddedUrls uses the page origin and always names the Bolt port', () => {
  expect(embeddedUrls({ protocol: 'http:', host: '127.0.0.1:8080', hostname: '127.0.0.1', port: '8080' })).toStrictEqual({
    http: 'http://127.0.0.1:8080',
    bolt: 'bolt://127.0.0.1:8080',
  })
  expect(embeddedUrls({ protocol: 'https:', host: 'example.test', hostname: 'example.test', port: '' })).toStrictEqual({
    http: 'https://example.test',
    bolt: 'bolt+s://example.test:443',
  })
  expect(embeddedUrls({ protocol: 'http:', host: '[::1]:9000', hostname: '[::1]', port: '9000' }).bolt).toBe(
    'bolt://[::1]:9000',
  )
})

test('describeError names the kind of failure and keeps the server message', () => {
  expect(describeError(new DatabaseError('database', 'Invalid input', '42000'))).toBe(
    'Database error: Invalid input (42000)',
  )
  expect(describeError(new DatabaseError('auth', 'bad credentials'))).toBe('Authentication failed: bad credentials')
})
