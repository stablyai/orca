import { describe, expect, it } from 'vitest'
import { readMcpAppCsp, readMcpAppToolResult } from './native-chat-mcp-app'

describe('readMcpAppCsp', () => {
  it('keeps only origins that cannot widen the app policy past what the server named', () => {
    expect(
      readMcpAppCsp({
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

describe('readMcpAppToolResult', () => {
  it('reads every shape Claude reports a result in as a CallToolResult', () => {
    const text = { type: 'text', text: 'done' }
    expect(readMcpAppToolResult('done')).toEqual({ content: [text] })
    expect(readMcpAppToolResult([text, { type: 'image', source: {} }])).toEqual({ content: [text] })
    expect(readMcpAppToolResult({ content: 'done', structuredContent: { id: 1 } })).toEqual({
      content: [text],
      structuredContent: { id: 1 }
    })
  })
})
