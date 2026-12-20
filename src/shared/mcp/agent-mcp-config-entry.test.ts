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

  it('leaves pasted entries with a bare $VAR the agent would fill in out of Orca', () => {
    const entry = {
      command: 'npx',
      args: ['-y', 'my-mcp-server', '--token', '$API_TOKEN'],
      env: { API_URL: 'https://api/$HOST' }
    }
    expect(agentMcpConfigEntry('docs', entry, 'pasted-json')).toBeNull()
    // An unmatched apostrophe is punctuation, not a quote: the $VAR after it still reads as one.
    expect(
      agentMcpConfigEntry('docs', { command: 'npx', args: ["don't show $HOME"] }, 'pasted-json')
    ).toBeNull()
    expect(
      agentMcpConfigEntry('docs', { type: 'http', url: 'https://api/$HOST' }, 'pasted-json')
    ).toBeNull()
    expect(
      agentMcpConfigEntry(
        'docs',
        { type: 'http', url, headers: { Authorization: '$KEY' } },
        'pasted-json'
      )
    ).toBeNull()
  })

  it('still reads single-quoted and escaped dollars in pasted entries as literals', () => {
    expect(
      agentMcpConfigEntry(
        'docs',
        { command: 'npx', args: ['-y', 'acme-mcp', '--match', "'v$TAG'"] },
        'pasted-json'
      )
    ).not.toBeNull()
    expect(
      agentMcpConfigEntry(
        'docs',
        { command: 'npx', args: ['-y', 'acme-mcp', '--path', 'c:\\$LIT'] },
        'pasted-json'
      )
    ).not.toBeNull()
  })

  it('keeps agent config files on their own spelling: bare $VAR stays mcp-json as written', () => {
    const entry = { command: 'npx', args: ['-y', 'my-mcp-server', '--token', '$API_TOKEN'] }
    expect(agentMcpConfigEntry('docs', entry, 'mcp-json')).not.toBeNull()
    expect(agentMcpConfigEntry('docs', entry, 'pi-json')).not.toBeNull()
    // Gemini documents `$VAR` expansion, so its entries already stay in the agent.
    expect(agentMcpConfigEntry('docs', entry, 'gemini')).toBeNull()
  })
})
