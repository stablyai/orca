import { describe, expect, it } from 'vitest'
import { getAgentLabel } from '../agent-title-identity'
import {
  getAgentLabel as getTerminalAgentLabel,
  resolveTerminalTitleAgentType,
  resolveTerminalTitlePolicyAgentType
} from '../terminal-title-agent-type'

describe('Pi and OMP state-marker terminal titles', () => {
  it.each([
    ['\u{1F535} OMP : gemini-project', 'OMP', 'omp'],
    ['\u{1F535} OMP > gemini-project', 'OMP', 'omp'],
    ['\u{1F535} OMP ! approve edit', 'OMP', 'omp'],
    ['tmux | OMP : fix codex auth', 'OMP', 'omp'],
    ['ssh | Pi > claude-repo', 'Pi', 'pi'],
    ['\u{1F535} \u03C0 : codex-app', 'Pi', 'pi'],
    ['tmux | \u{1F535} OMP > claude-repo', 'OMP', 'omp']
  ] as const)(
    'classifies prefixed state-marker title %s as %s in both title readers',
    (title, label, agent) => {
      expect(getAgentLabel(title)).toBe(label)
      expect(getTerminalAgentLabel(title)).toBe(label)
      expect(resolveTerminalTitleAgentType(title)).toBe(agent)
      expect(resolveTerminalTitlePolicyAgentType(title)).toBe(agent)
    }
  )

  it.each([
    ['\u280b Compare OMP > Pi : speed', 'claude', null],
    ['\u280b check Pi : docs', 'claude', null],
    ['\u280b OMP : docs', 'claude', null],
    ['\u25d0 OMP : docs', 'claude', null],
    ['\u280b compare tools | Pi : docs', 'claude', null],
    ['codex fix OMP : parser', 'codex', 'codex']
  ] as const)('keeps task text %s with its own agent', (title, agent, policyAgent) => {
    expect(resolveTerminalTitleAgentType(title)).toBe(agent)
    expect(resolveTerminalTitlePolicyAgentType(title)).toBe(policyAgent)
  })

  it.each(['\u2733', '.', '*'])('keeps Claude %s titles mentioning OMP state text', (prefix) => {
    const title = `${prefix} Check OMP : parser`
    expect(getAgentLabel(title)).toBe('Claude Code')
    expect(getTerminalAgentLabel(title)).toBe('Claude Code')
  })

  it('keeps Claude braille titles with unspaced OMP: text under Claude Code', () => {
    const title = '\u280b OMP: fix parser'
    expect(getAgentLabel(title)).toBe('Claude Code')
    expect(getTerminalAgentLabel(title)).toBe('Claude Code')
  })
})
