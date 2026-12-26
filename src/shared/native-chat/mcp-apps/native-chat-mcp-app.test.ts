import { describe, expect, it } from 'vitest'
import { readMcpAppCsp } from './native-chat-mcp-app'

describe('readMcpAppCsp', () => {
  it('keeps only origins that cannot widen the app policy past what the server named', async () => {
    expect(
      await readMcpAppCsp({
        connectDomains: [
          'https://api.example.com',
          'wss://live.example.com:8443',
          'https://*.cdn.example.com',
          "'self'",
          '*',
          'https:',
          'https://*.com',
          'https://a.example.com; script-src *',
          'https://a.example.com/path',
          'javascript:alert(1)',
          'http://localhost:5173',
          'http://app.localhost',
          'http://127.0.0.1:15240',
          'http://2130706433:15240',
          'http://0x7f.1',
          'http://0.0.0.0',
          'http://0'
        ],
        resourceDomains: 'https://esm.sh',
        frameDomains: ['https://www.youtube.com']
      })
    ).toEqual({
      connectDomains: [
        'https://api.example.com',
        'wss://live.example.com:8443',
        'https://*.cdn.example.com'
      ]
    })
  })
})
