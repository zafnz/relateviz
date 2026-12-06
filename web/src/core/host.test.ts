import { expect, test } from 'vitest'
import { describeHost } from './host.ts'

test('reports the page URL without query or fragment', () => {
  expect(describeHost({ origin: 'http://127.0.0.1:8080', pathname: '/app/' })).toEqual({
    kind: 'static',
    url: 'http://127.0.0.1:8080/app/',
  })
})
