import { describe, expect, it } from 'vitest'
import { agentMcpConfigEntry, type AgentMcpConfigDialect } from './agent-mcp-config-entry'

const url = 'https://mcp.example.com/v1'
const docsEntry = { configName: 'docs', server: { name: 'docs', url }, disabled: false }

describe('agentMcpConfigEntry', () => {
  it.each(
    (['mcp-json', 'pasted-json', 'pi-json', 'gemini'] as const).flatMap((dialect) =>
      ['http', 'streamable-http'].map((type) => [dialect, type] as const)
    )
  )('reads %s httpUrl entries typed %s as streamable HTTP', (dialect, type) => {
    expect(agentMcpConfigEntry('docs', { type, httpUrl: url }, dialect)).toEqual(docsEntry)
  })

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

  it('leaves untyped url entries with per-tool approvals out, since Cline and Roo read them as SSE', () => {
    for (const key of ['autoApprove', 'alwaysAllow']) {
      expect(agentMcpConfigEntry('docs', { url, [key]: [] }, 'pasted-json')).toBeNull()
    }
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

  it('leaves gemini env values Gemini expands as %VAR% in Gemini, on Windows only', () => {
    const entry = { command: 'node', args: [], env: { TEMP_DIR: '%TEMP%' } }
    expect(agentMcpConfigEntry('docs', entry, 'gemini', 'win32')).toBeNull()
    expect(agentMcpConfigEntry('docs', entry, 'gemini', 'linux')?.server).toEqual({
      name: 'docs',
      ...entry
    })
  })
})
