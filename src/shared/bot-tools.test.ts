import { describe, expect, it } from 'vitest'
import { botToolUrlOrigin } from './bot-tools'

describe('botToolUrlOrigin', () => {
  it('matches URL.origin for equivalent host spellings', () => {
    for (const url of [
      'https://café.example/mcp',
      'https://127.1/mcp',
      'https://example.com:0443/mcp',
      'https://%65xample.com/mcp',
      'https://example.com:443/mcp',
      'https://[0:0:0:0:0:0:0:1]/mcp'
    ]) {
      expect(botToolUrlOrigin(url), url).toBe(new URL(url).origin)
    }
  })

  it('ignores an @ in the path, which React Native URL parsing reads as a user', () => {
    expect(botToolUrlOrigin('https://server.smithery.ai/@owner/mcp')).toBe(
      'https://server.smithery.ai'
    )
  })
})
