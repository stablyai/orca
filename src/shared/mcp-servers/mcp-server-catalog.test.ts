import { describe, expect, it } from 'vitest'
import { MCP_SERVER_CATALOG, MCP_SERVER_CATALOG_CATEGORIES } from './mcp-server-catalog'

describe('MCP_SERVER_CATALOG', () => {
  it('lists unique ids under catalog categories, with Suno.cn as browser sign-in', () => {
    const ids = MCP_SERVER_CATALOG.map((entry) => entry.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(MCP_SERVER_CATALOG.find((entry) => entry.id === 'suno-cn')).toMatchObject({
      name: 'Suno.cn 苏诺之音',
      url: 'https://agent.suno.cn/mcp/v1',
      signIn: 'browser',
      category: 'more'
    })
    expect(MCP_SERVER_CATALOG.find((entry) => entry.id === 'suno-cn')?.headers).toBeUndefined()
    for (const entry of MCP_SERVER_CATALOG) {
      expect(MCP_SERVER_CATALOG_CATEGORIES).toContain(entry.category)
    }
  })
})
