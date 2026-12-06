import { describe, expect, it } from 'vitest'
import { agentMcpConfigEntry } from './agent-mcp-config-entry'

const url = 'https://mcp.example.com/v1'
const docsEntry = { configName: 'docs', server: { name: 'docs', url }, disabled: false }

describe('agentMcpConfigEntry', () => {
  it.each(
    (['mcp-json', 'pi-json', 'gemini'] as const).flatMap((dialect) =>
      ['http', 'streamable-http'].map((type) => [dialect, type] as const)
    )
  )('reads %s httpUrl entries typed %s as streamable HTTP', (dialect, type) => {
    expect(agentMcpConfigEntry('docs', { type, httpUrl: url }, dialect)).toEqual(docsEntry)
  })

  it.each(['mcp-json', 'pi-json'] as const)(
    'leaves %s typed entries with httpUrl beside url or serverUrl in the agent',
    (dialect) => {
      for (const type of ['http', 'streamable-http']) {
        for (const otherKey of ['url', 'serverUrl']) {
          const entry = { type, [otherKey]: 'https://b.example.com', httpUrl: url }
          expect(agentMcpConfigEntry('docs', entry, dialect)).toBeNull()
        }
      }
    }
  )

  it('reads gemini httpUrl ahead of url, as Gemini does', () => {
    const entry = { type: 'http', url: 'https://b.example.com', httpUrl: url }
    expect(agentMcpConfigEntry('docs', entry, 'gemini')).toEqual(docsEntry)
  })
})
