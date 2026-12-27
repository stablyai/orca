import { describe, expect, it } from 'vitest'
import { MCP_CONFIG_INSPECTION_MAX_FIELD_BYTES } from './mcp-config-inspection-limits'
import { summarizeMcpServer } from './mcp-server-inspection'

describe('summarizeMcpServer', () => {
  it('recognizes serverUrl entries as valid HTTP servers', () => {
    expect(
      summarizeMcpServer('figma', {
        serverUrl: 'https://mcp.figma.com/mcp'
      })
    ).toEqual({
      name: 'figma',
      transport: 'http',
      status: 'enabled',
      command: undefined,
      url: 'https://mcp.figma.com/mcp',
      env: undefined
    })
  })

  it('prefers url over httpUrl and serverUrl while skipping blank values', () => {
    expect(
      summarizeMcpServer('docs', {
        url: '   ',
        httpUrl: '',
        serverUrl: ' https://mcp.example.com/v1 '
      })
    ).toMatchObject({
      transport: 'http',
      status: 'enabled',
      url: 'https://mcp.example.com/v1'
    })
  })

  it('enforces the field length limit on serverUrl', () => {
    const oversized = `https://example.com/${'a'.repeat(MCP_CONFIG_INSPECTION_MAX_FIELD_BYTES)}`
    expect(summarizeMcpServer('oversized', { serverUrl: oversized })).toEqual({
      name: 'oversized',
      transport: 'unknown',
      status: 'invalid',
      env: undefined,
      issue: 'URL exceeds the MCP inspection field limit.',
      issueCode: 'url-too-long'
    })
  })

  it('reads explicit transport field when type is omitted', () => {
    expect(
      summarizeMcpServer('local-cli', {
        transport: 'stdio',
        command: 'npx',
        url: 'https://ignored.example.com/mcp'
      })
    ).toEqual({
      name: 'local-cli',
      transport: 'stdio',
      status: 'enabled',
      command: 'npx',
      url: undefined,
      env: undefined
    })

    expect(summarizeMcpServer('remote-missing-url', { transport: 'http' })).toEqual({
      name: 'remote-missing-url',
      transport: 'http',
      status: 'invalid',
      env: undefined,
      issue: 'Missing URL.',
      issueCode: 'missing-url'
    })
  })

  it.each(['streamableHttp', 'streamable_http'])(
    'recognizes %s as an HTTP transport spelling',
    (spelling) => {
      expect(summarizeMcpServer('missing', { type: spelling })).toMatchObject({
        transport: 'http',
        status: 'invalid',
        issueCode: 'missing-url'
      })

      expect(summarizeMcpServer('missing-via-transport', { transport: spelling })).toMatchObject({
        transport: 'http',
        status: 'invalid',
        issueCode: 'missing-url'
      })
    }
  )

  it('preserves existing precedence and blank-field rejection', () => {
    expect(
      summarizeMcpServer('typed-stdio', {
        type: 'stdio',
        transport: 'http',
        command: '   '
      })
    ).toMatchObject({
      transport: 'stdio',
      status: 'invalid',
      issueCode: 'missing-command'
    })

    expect(
      summarizeMcpServer('url-first', {
        url: 'https://primary.example.com/mcp',
        serverUrl: 'https://fallback.example.com/mcp'
      })
    ).toMatchObject({
      transport: 'http',
      status: 'enabled',
      url: 'https://primary.example.com/mcp'
    })
  })
})
