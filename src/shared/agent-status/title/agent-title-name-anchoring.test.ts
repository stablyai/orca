import { describe, expect, it } from 'vitest'
import { agentForShellCommand } from './agent-title-name-anchoring'

describe('agentForShellCommand management commands', () => {
  it.each([
    'claude --version',
    'claude --help',
    'claude mcp list',
    'openclaw logs --follow',
    'openclaw gateway status',
    'codex login',
    'codex --version',
    'gemini --help'
  ])('does not anchor a session logo for %s', (title) => {
    expect(agentForShellCommand(title)).toBeNull()
  })

  it.each([
    ['claude --resume', 'claude'],
    ['claude "fix the bug"', 'claude'],
    ['openclaw chat', 'openclaw'],
    ['codex fix the tests', 'codex']
  ])('still anchors %s', (title, agent) => {
    expect(agentForShellCommand(title)).toBe(agent)
  })
})
