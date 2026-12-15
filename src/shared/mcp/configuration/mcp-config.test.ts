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
    [{ command: 'npx' }, 'stdio', 'enabled']
  ])('summarizes %j as %s/%s', (entry, transport, status) => {
    const inspection = inspectMcpConfigContent(
      workspaceMcpConfig,
      JSON.stringify({ mcpServers: { server: entry } })
    )

    expect(inspection.servers[0]).toMatchObject({ transport, status })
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

  it('attaches inspection error codes for invalid JSON and server issues', () => {
    const invalidJson = inspectMcpConfigContent(workspaceMcpConfig, '{bad json')
    expect(invalidJson.errorCode).toBe('invalid-json')
    expect(invalidJson.errorDetail).toBeTruthy()
    expect(invalidJson.error).toBe(invalidJson.errorDetail)

    const invalidServers = inspectMcpConfigContent(
      workspaceMcpConfig,
      JSON.stringify({
        mcpServers: {
          notObj: 'invalid',
          noTransport: {},
          noUrl: { type: 'http' },
          noCmd: { type: 'stdio' }
        }
      })
    )
    expect(invalidServers.servers.map((server) => server.issueCode)).toEqual([
      'entry-not-object',
      'missing-command-or-url',
      'missing-url',
      'missing-command'
    ])
  })
})
