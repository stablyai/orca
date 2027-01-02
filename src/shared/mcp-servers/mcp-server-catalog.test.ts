import { describe, expect, it } from 'vitest'
import { MCP_SERVER_CATALOG } from './mcp-server-catalog'

describe('MCP_SERVER_CATALOG', () => {
  it('has unique entry ids', () => {
    const ids = MCP_SERVER_CATALOG.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
