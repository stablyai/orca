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

  it.each(['mcp-json', 'pi-json', 'gemini'] as const)(
    'leaves %s entries that mix stdio and remote keys in the agent',
    (dialect) => {
      const mixed = [
        { url, env: { API_KEY: 'secret' } },
        { url, args: ['--flag'] },
        { url, command: 123 },
        { httpUrl: url, env: { API_KEY: 'secret' } },
        { command: 'npx', url },
        { command: 'npx', httpUrl: url },
        { command: 'npx', headers: { Authorization: 'Bearer token' } }
      ]
      for (const entry of mixed) {
        expect(agentMcpConfigEntry('docs', entry, dialect)).toBeNull()
      }
      if (dialect !== 'gemini') {
        expect(
          agentMcpConfigEntry('docs', { serverUrl: url, env: { API_KEY: 'secret' } }, dialect)
        ).toBeNull()
        expect(
          agentMcpConfigEntry('docs', { command: 'npx', serverUrl: url }, dialect)
        ).toBeNull()
      }
    }
  )

  it.each(['opencode-v1', 'opencode-v2'] as const)(
    'leaves %s entries that mix local and remote keys in the agent',
    (dialect) => {
      const mixed = [
        { type: 'remote', url, environment: { API_KEY: 'secret' } },
        { type: 'remote', url, command: ['npx'] },
        { type: 'local', command: ['npx'], url },
        { type: 'local', command: ['npx'], headers: { Authorization: 'Bearer token' } }
      ]
      for (const entry of mixed) {
        expect(agentMcpConfigEntry('docs', entry, dialect)).toBeNull()
      }
    }
  )

  it.each(['codex-toml', 'grok-toml'] as const)(
    'leaves %s entries that mix stdio and remote keys in the agent',
    (dialect) => {
      const headerKey = dialect === 'codex-toml' ? 'http_headers' : 'headers'
      const mixed = [
        { url, env: { API_KEY: 'secret' } },
        { url, args: ['--flag'] },
        { command: 'npx', url },
        { command: 'npx', [headerKey]: { Authorization: 'Bearer token' } }
      ]
      for (const entry of mixed) {
        expect(agentMcpConfigEntry('docs', entry, dialect)).toBeNull()
      }
    }
  )

  it('still reads pure stdio and pure remote entries', () => {
    expect(
      agentMcpConfigEntry(
        'local',
        { command: 'npx', args: ['-y', 'mcp-server'], env: { API_KEY: 'secret' } },
        'mcp-json'
      )
    ).toEqual({
      configName: 'local',
      server: {
        name: 'local',
        command: 'npx',
        args: ['-y', 'mcp-server'],
        env: { API_KEY: 'secret' }
      },
      disabled: false
    })
    expect(
      agentMcpConfigEntry('docs', { url, headers: { Authorization: 'Bearer token' } }, 'mcp-json')
    ).toEqual({
      configName: 'docs',
      server: { name: 'docs', url, headers: { Authorization: 'Bearer token' } },
      disabled: false
    })
  })
})
