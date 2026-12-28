import { describe, expect, it } from 'vitest'
import { agentMcpConfigEntry, type AgentMcpConfigDialect } from './agent-mcp-config-entry'

const url = 'https://mcp.example.com/v1'
const docsEntry = { configName: 'docs', server: { name: 'docs', url }, disabled: false }

describe('agentMcpConfigEntry', () => {
  it.each(['streamableHttp', 'streamable_http'].flatMap((type) => [{ type }, { transport: type }]))(
    'reads pasted entries declared %j as streamable HTTP, but no agent file',
    (declared) => {
      expect(agentMcpConfigEntry('docs', { ...declared, url }, 'pasted-json')).toEqual(docsEntry)
      // Grok reads `type` but not `transport`.
      const agentDialects: readonly AgentMcpConfigDialect[] =
        'type' in declared
          ? ['mcp-json', 'pi-json', 'gemini', 'grok-toml']
          : ['mcp-json', 'pi-json', 'gemini']
      for (const dialect of agentDialects) {
        expect(agentMcpConfigEntry('docs', { ...declared, url }, dialect)).toBeNull()
      }
    }
  )

  it('drops per-tool approvals only from pasted entries', () => {
    for (const key of ['autoApprove', 'alwaysAllow']) {
      const entry = { type: 'http', url, [key]: ['search'] }
      expect(agentMcpConfigEntry('docs', entry, 'pasted-json')).toEqual(docsEntry)
      expect(agentMcpConfigEntry('docs', entry, 'mcp-json')).toBeNull()
    }
  })
})
