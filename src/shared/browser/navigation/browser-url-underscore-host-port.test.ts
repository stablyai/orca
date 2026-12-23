import { describe, expect, it } from 'vitest'
import { normalizeBrowserNavigationUrl } from './browser-url'

describe('scheme-less host:port with underscores', () => {
  it.each([
    ['my_service:3000', 'http://my_service:3000/'],
    ['my_app.local:3000', 'http://my_app.local:3000/'],
    ['my_service:3000/health?x=1', 'http://my_service:3000/health?x=1'],
    ['my-service:3000', 'http://my-service:3000/'],
    ['myapp.local:3000', 'http://myapp.local:3000/'],
    ['my_app.example.com:3000', 'https://my_app.example.com:3000/']
  ])('resolves %s to %s', (input, expected) => {
    expect(normalizeBrowserNavigationUrl(input, 'google')).toBe(expected)
  })
})
