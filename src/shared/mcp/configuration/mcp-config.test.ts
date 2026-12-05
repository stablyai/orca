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
})
