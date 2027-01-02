import { describe, expect, it } from 'vitest'
import { BOT_MCP_APPS } from '../bots/connectors/bot-mcp-apps'
import { MCP_SERVER_CATALOG } from './mcp-server-catalog'

describe('MCP_SERVER_CATALOG', () => {
  it('includes Altworthy under docs with no sign-in required', () => {
    const botApp = BOT_MCP_APPS.find((app) => app.id === 'altworthy')
    expect(botApp).toEqual({
      id: 'altworthy',
      name: 'Altworthy',
      line: 'Find software alternatives and compare products',
      url: 'https://altworthy.com/mcp',
      signIn: 'none',
      category: 'docs'
    })

    const entry = MCP_SERVER_CATALOG.find((item) => item.id === 'altworthy')
    expect(entry).toEqual({
      id: 'altworthy',
      name: 'Altworthy',
      line: 'Find software alternatives and compare products',
      url: 'https://altworthy.com/mcp',
      signIn: 'none',
      category: 'docs'
    })
  })

  it('has unique entry ids', () => {
    const ids = MCP_SERVER_CATALOG.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
