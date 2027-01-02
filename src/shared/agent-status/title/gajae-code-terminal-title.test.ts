import { describe, expect, it } from 'vitest'
import { agentForNativeFrame } from './agent-title-name-anchoring'
import { getAgentLabel } from './agent-title-identity'
import {
  resolveExplicitTerminalTitleAgentType,
  resolveTerminalTitleAgentType,
  resolveTerminalTitlePolicyAgentType
} from './terminal-title-agent-type'

describe('Gajae Code terminal title identity', () => {
  it('keeps a Claude spinner title that only mentions gjc with Claude', () => {
    const title = '◐ fix gjc wrapper'
    expect(agentForNativeFrame(title)).toBeNull()
    expect(getAgentLabel(title)).toBe('Claude Code')
    expect(resolveTerminalTitleAgentType(title)).toBe('claude')
    expect(resolveExplicitTerminalTitleAgentType(title)).toBeNull()
    expect(resolveTerminalTitlePolicyAgentType(title)).toBeNull()
  })

  it.each([
    'GJC',
    'GJC: fix auth',
    'GJC: fix gjc wrapper',
    'GJC: fix codex',
    'GJC: fix opencode',
    'GJC: fix gemini adapter',
    'GJC: gemini session',
    'Gajae Code',
    '⠋ gjc'
  ])('keeps real GJC title %s as Gajae Code', (title) => {
    expect(agentForNativeFrame(title)).toBe('gajae-code')
    expect(getAgentLabel(title)).toBe('Gajae Code')
    expect(resolveTerminalTitleAgentType(title)).toBe('gajae-code')
    expect(resolveExplicitTerminalTitleAgentType(title)).toBe('gajae-code')
    expect(resolveTerminalTitlePolicyAgentType(title)).toBe('gajae-code')
  })

  it.each(['host | GJC: fix auth', 'host | GJC: fix gemini'])(
    'keeps neutral-wrapped GJC title %s as Gajae Code',
    (title) => {
      expect(getAgentLabel(title)).toBe('Gajae Code')
      expect(resolveTerminalTitleAgentType(title)).toBe('gajae-code')
      expect(resolveExplicitTerminalTitleAgentType(title)).toBe('gajae-code')
      expect(resolveTerminalTitlePolicyAgentType(title)).toBe('gajae-code')
    }
  )

  it.each(['GJC: test | OC | session', 'GJC: test | Pi : session'])(
    'keeps outer GJC frame %s ahead of wrapped OpenCode and Pi markers',
    (title) => {
      expect(getAgentLabel(title)).toBe('Gajae Code')
      expect(resolveTerminalTitleAgentType(title)).toBe('gajae-code')
      expect(resolveExplicitTerminalTitleAgentType(title)).toBe('gajae-code')
    }
  )

  it.each([
    ['claude.exe - task', 'Claude Code', 'claude'],
    ['claude.cmd - task', 'Claude Code', 'claude'],
    ['claude - task', 'Claude Code', 'claude'],
    ['claude.exe', 'Claude Code', 'claude'],
    ['claude-project', null, null]
  ] as const)('keeps Claude executable suffix identity for %s', (title, label, agent) => {
    expect(getAgentLabel(title)).toBe(label)
    expect(resolveTerminalTitleAgentType(title)).toBe(agent)
  })

  it.each([
    ['✦ gjc', 'Gemini CLI', 'gemini'],
    ['✳ gjc', 'Claude Code', 'claude']
  ] as const)(
    "does not treat other agents' glyph title %s as Gajae Code",
    (title, label, agent) => {
      expect(getAgentLabel(title)).toBe(label)
      expect(resolveTerminalTitleAgentType(title)).toBe(agent)
      expect(resolveTerminalTitleAgentType(title)).not.toBe('gajae-code')
    }
  )

  it.each([
    ['fix gjc wrapper', null, null],
    ['vim gjc notes', null, null],
    ['✳ fix gjc wrapper', 'Claude Code', 'claude'],
    ['Claude Code: fix gjc', 'Claude Code', 'claude'],
    ['Claude Code: fix codex', 'Claude Code', 'claude'],
    ['claude-project | Codex: fix claude', 'Codex', 'codex'],
    ['OpenCode | fix gjc wrapper', 'OpenCode', 'opencode'],
    ['OC | session', 'OpenCode', 'opencode'],
    ['Pi : session', 'Pi', 'pi'],
    ['Antigravity - gjc', 'Antigravity', 'antigravity'],
    ['Codex | gjc', 'Codex', 'codex']
  ] as const)('leaves ordinary task text or another agent %s alone', (title, label, agent) => {
    expect(getAgentLabel(title)).toBe(label)
    expect(resolveTerminalTitleAgentType(title)).toBe(agent)
    expect(resolveTerminalTitleAgentType(title)).not.toBe('gajae-code')
  })
})
