import { describe, expect, it } from 'vitest'
import { getAgentLabel, isClaudeAgent } from '../agent-title-identity'
import { detectAgentStatusFromTitle } from '../agent-title-status'
import {
  getAgentLabel as getTerminalAgentLabel,
  isClaudeAgent as isTerminalClaudeAgent,
  resolveExplicitTerminalTitleAgentType,
  resolveTerminalTitleAgentType
} from '../terminal-title-agent-type'
import { DSH_WHALE } from './dsh-terminal-title'

// DSH emits star + whale at rest and braille + whale while working.
describe('DeepSeek Harness terminal titles', () => {
  it.each([
    [`\u280b ${DSH_WHALE} fix auth`, 'working'],
    [`\u2726 ${DSH_WHALE} `, null],
    [`\u2726 ${DSH_WHALE} fix auth`, null],
    [`${DSH_WHALE} fix auth`, null]
  ] as const)(
    'classifies DSH title %s as DeepSeek Harness, not Claude Code or unknown',
    (title, status) => {
      expect(isClaudeAgent(title)).toBe(false)
      expect(isTerminalClaudeAgent(title)).toBe(false)
      expect(getAgentLabel(title)).toBe('DeepSeek Harness')
      expect(getTerminalAgentLabel(title)).toBe('DeepSeek Harness')
      expect(resolveTerminalTitleAgentType(title)).toBe('dsh')
      expect(resolveExplicitTerminalTitleAgentType(title)).toBe('dsh')
      expect(detectAgentStatusFromTitle(title)).toBe(status)
    }
  )

  it.each(['\u2733', '.', '*'])('keeps a Claude %s title whose task names the whale', (prefix) => {
    const title = `${prefix} Fix ${DSH_WHALE} parser`
    expect(isClaudeAgent(title)).toBe(true)
    expect(isTerminalClaudeAgent(title)).toBe(true)
    expect(getAgentLabel(title)).toBe('Claude Code')
    expect(getTerminalAgentLabel(title)).toBe('Claude Code')
  })

  it('keeps non-DSH Claude braille and Gemini star titles under their own owners', () => {
    const claudeTitle = '\u280b Fix DSH parser'
    expect(isClaudeAgent(claudeTitle)).toBe(true)
    expect(getAgentLabel(claudeTitle)).toBe('Claude Code')

    const geminiTitle = '\u2726 Fix DSH parser'
    expect(isClaudeAgent(geminiTitle)).toBe(false)
    expect(getAgentLabel(geminiTitle)).toBe('Gemini CLI')
  })
})
