import { describe, expect, it } from 'vitest'
import { inspectMcpConfigContent, type McpConfigCandidate } from './mcp-config'

const workspaceMcpConfig: McpConfigCandidate = {
  format: 'workspace',
  label: 'Workspace',
  relativePath: '.mcp.json',
  serversPath: ['mcpServers']
}

describe('inspectMcpConfigContent', () => {
  it('accepts strict JSON with a leading UTF-8 BOM and lists its servers', () => {
    const inspection = inspectMcpConfigContent(
      workspaceMcpConfig,
      '\uFEFF{ "mcpServers": { "github": { "command": "npx" } } }'
    )

    expect(inspection.status).toBe('valid')
    expect(inspection.servers).toEqual([expect.objectContaining({ name: 'github' })])
  })

  it.each([
    [{ type: 'stdio' }, 'stdio', 'invalid'],
    [{ type: 'stdio', url: 'https://example.com/mcp' }, 'stdio', 'invalid'],
    [{ type: 'local', url: 'https://example.com/mcp' }, 'stdio', 'invalid'],
    [{ transport: 'sse', command: 'npx' }, 'stdio', 'enabled'],
    [{ command: '   ' }, 'unknown', 'invalid'],
    [{ type: 'http', url: ' \t ' }, 'http', 'invalid'],
    [{ serverUrl: 'https://example.com/mcp' }, 'unknown', 'invalid'],
    [{ type: 'sse', url: 'https://example.com/sse' }, 'http', 'enabled'],
    [{ command: 'npx' }, 'stdio', 'enabled'],
    [{ type: 'streamableHttp' }, 'http', 'invalid'],
    [{ type: 'streamable_http', url: ' \t ' }, 'http', 'invalid'],
    [{ transport: 'streamableHttp' }, 'http', 'invalid'],
    [{ type: 'websocket' }, 'unknown', 'invalid'],
    [{ type: 'bogus' }, 'unknown', 'invalid']
  ])('summarizes %j as %s/%s', (entry, transport, status) => {
    const inspection = inspectMcpConfigContent(
      workspaceMcpConfig,
      JSON.stringify({ mcpServers: { server: entry } })
    )

    expect(inspection.servers[0]).toMatchObject({ transport, status })
  })

  it('reports Missing URL. for streamableHttp / streamable_http entries without a url', () => {
    for (const entry of [
      { type: 'streamableHttp' },
      { type: 'streamable_http', url: ' ' },
      { transport: 'streamableHttp' }
    ]) {
      const inspection = inspectMcpConfigContent(
        workspaceMcpConfig,
        JSON.stringify({ mcpServers: { server: entry } })
      )
      expect(inspection.servers[0]).toMatchObject({
        transport: 'http',
        status: 'invalid',
        issue: 'Missing URL.'
      })
    }
  })

  it('keeps only the field used by the declared transport', () => {
    const inspection = inspectMcpConfigContent(
      workspaceMcpConfig,
      JSON.stringify({
        mcpServers: { server: { type: 'stdio', command: 'npx', url: 'https://example.com/mcp' } }
      })
    )

    expect(inspection.servers[0]).toMatchObject({
      transport: 'stdio',
      status: 'enabled',
      command: 'npx'
    })
    expect(inspection.servers[0]?.url).toBeUndefined()
  })
})
