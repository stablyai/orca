import { describe, expect, it } from 'vitest'
import {
  botTerminalReference,
  isLocalTerminalEnvironment,
  parseBotTerminalReference,
  resolveTerminalEnvironmentMatch
} from './bot-terminal-references'

describe('bot terminal references', () => {
  it('parses bare and environment-scoped terminal links', () => {
    expect(parseBotTerminalReference('terminal:term_abc123')).toEqual({
      environment: null,
      handle: 'term_abc123'
    })
    expect(parseBotTerminalReference('terminal:build-server:term_abc123')).toEqual({
      environment: 'build-server',
      handle: 'term_abc123'
    })
    expect(parseBotTerminalReference('terminal:runtime:env-1:term_story_42')).toEqual({
      environment: 'runtime:env-1',
      handle: 'term_story_42'
    })
    expect(parseBotTerminalReference('terminal:Dev%20Box:term_abc123')).toEqual({
      environment: 'Dev Box',
      handle: 'term_abc123'
    })
  })

  it('rejects malformed handles, control characters, and non-terminal schemes', () => {
    expect(parseBotTerminalReference('item:42')).toBeNull()
    expect(parseBotTerminalReference('https://example.com')).toBeNull()
    expect(parseBotTerminalReference('terminal:')).toBeNull()
    expect(parseBotTerminalReference('terminal:not_a_handle')).toBeNull()
    expect(parseBotTerminalReference('terminal:build-server:not_a_handle')).toBeNull()
    expect(parseBotTerminalReference('terminal::term_abc123')).toBeNull()
    expect(parseBotTerminalReference('terminal:http://evil:term_abc123')).toBeNull()
    expect(parseBotTerminalReference('terminal:env%ZZ:term_abc123')).toBeNull()
    expect(parseBotTerminalReference('terminal:env%00:term_abc123')).toBeNull()
    expect(parseBotTerminalReference('terminal:env name:term_abc123')).toBeNull()
  })

  it('round-trips formatted terminal references through parsing', () => {
    const scoped = botTerminalReference('Story [A] Gate', 'term_gate_1', 'Build Server')
    expect(scoped).toBe('[Story (A) Gate](terminal:Build%20Server:term_gate_1)')
    const match = /\(([^)]+)\)$/.exec(scoped)
    expect(parseBotTerminalReference(match?.[1])).toEqual({
      environment: 'Build Server',
      handle: 'term_gate_1'
    })

    const unscoped = botTerminalReference('  ', 'term_bare_2')
    expect(unscoped).toBe('[term_bare_2](terminal:term_bare_2)')
    expect(isLocalTerminalEnvironment('local')).toBe(true)
    expect(isLocalTerminalEnvironment(' LOCAL ')).toBe(true)
    expect(isLocalTerminalEnvironment('build-server')).toBe(false)
  })

  it('percent-encodes parentheses in environment names so Markdown destinations stay intact', () => {
    for (const envName of ['Build)Server', 'Build(Server', 'Build Server (staging)']) {
      const formatted = botTerminalReference('Build Log', 'term_paren_1', envName)
      expect(formatted).not.toMatch(/\]\([^)]*\([^)]*\)/)
      const match = /^\[Build Log\]\(([^()]+)\)$/.exec(formatted)
      expect(match?.[1]).toBeTruthy()
      expect(parseBotTerminalReference(match?.[1])).toEqual({
        environment: envName,
        handle: 'term_paren_1'
      })
    }
    expect(botTerminalReference('Build Log', 'term_paren_1', 'Build)Server')).toBe(
      '[Build Log](terminal:Build%29Server:term_paren_1)'
    )
    expect(botTerminalReference('Build Log', 'term_paren_1', 'Build(Server')).toBe(
      '[Build Log](terminal:Build%28Server:term_paren_1)'
    )
  })

  it('resolves environment selectors by id, runtime:<id>, runtimeId, or case-insensitive name', () => {
    const hosts = [
      { id: 'env-build', name: 'Build Server', runtimeId: 'rt-build' },
      { id: 'env-dev', name: 'Dev Box', runtimeId: 'rt-dev' }
    ]
    expect(resolveTerminalEnvironmentMatch('env-build', hosts)).toEqual({
      kind: 'matched',
      item: hosts[0]
    })
    expect(resolveTerminalEnvironmentMatch('runtime:env-dev', hosts)).toEqual({
      kind: 'matched',
      item: hosts[1]
    })
    expect(resolveTerminalEnvironmentMatch('rt-build', hosts)).toEqual({
      kind: 'matched',
      item: hosts[0]
    })
    expect(resolveTerminalEnvironmentMatch('build server', hosts)).toEqual({
      kind: 'matched',
      item: hosts[0]
    })
    expect(resolveTerminalEnvironmentMatch('unknown', hosts)).toEqual({ kind: 'missing' })

    const duplicateNames = [
      { id: 'env-1', name: 'Runner', runtimeId: 'rt-1' },
      { id: 'env-2', name: 'runner', runtimeId: 'rt-2' }
    ]
    expect(resolveTerminalEnvironmentMatch('Runner', duplicateNames)).toEqual({
      kind: 'ambiguous',
      items: duplicateNames
    })
  })
})
