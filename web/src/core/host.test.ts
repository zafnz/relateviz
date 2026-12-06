import { expect, test } from 'vitest'
import { detectHost } from './host.ts'

const fakeFetch = (response: Response | Error): typeof fetch =>
  () => (response instanceof Error ? Promise.reject(response) : Promise.resolve(response))

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })

test('reads the local database and URL from the native session endpoint', async () => {
  const host = await detectHost(fakeFetch(json({ database: { name: 'my.rl', readOnly: true }, url: null })))
  expect(host).toStrictEqual({ kind: 'native', database: { name: 'my.rl', readOnly: true }, url: null })
  expect(await detectHost(fakeFetch(json({ database: null, url: 'bolt://db:7687' })))).toStrictEqual({
    kind: 'native',
    database: null,
    url: 'bolt://db:7687',
  })
})

test('treats anything else as a static server', async () => {
  expect(await detectHost(fakeFetch(new Response('not found', { status: 404 })))).toStrictEqual({ kind: 'static' })
  // A static server that answers every path with the page itself.
  const html = new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } })
  expect(await detectHost(fakeFetch(html))).toStrictEqual({ kind: 'static' })
  expect(await detectHost(fakeFetch(new TypeError('offline')))).toStrictEqual({ kind: 'static' })
})
