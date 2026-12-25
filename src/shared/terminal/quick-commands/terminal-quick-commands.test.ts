import { TerminalQuickCommandsUpdate } from '../../rpc-contract/terminal/terminal-quick-command-params'
import { describe, expect, it } from 'vitest'
import {
  normalizeTerminalQuickCommands,
  parseNormalizedTerminalQuickCommands
} from './terminal-quick-commands'

describe('normalizeTerminalQuickCommands text cut', () => {
  // A saved command must survive a second normalize, or remote reads reject the whole list.
  it.each([
    ['a label emoji dropped after a space', `${'x'.repeat(78)} \u{1F600}tail`, 'echo hi'],
    ['a label space at the limit', `${'x'.repeat(79)} tail`, 'echo hi'],
    ['a command emoji at the limit', 'run', `${'x'.repeat(3999)}\u{1F600}`],
    ['a command space at the limit', 'run', `${'x'.repeat(3999)} y`]
  ])('stays well formed and stable with %s', (_case, label, command) => {
    const [saved] = normalizeTerminalQuickCommands([
      { id: 'q1', label, command, scope: { type: 'global' } }
    ])
    expect(saved.label.isWellFormed()).toBe(true)
    expect(saved.action === 'terminal-command' && saved.command.isWellFormed()).toBe(true)
    expect(parseNormalizedTerminalQuickCommands([saved])).not.toBeNull()
  })
})

it('round-trips agent launch choices through a paired edit and authoritative reload', () => {
  const command = {
    id: 'q',
    label: 'Review',
    action: 'agent-prompt',
    agent: 'claude',
    prompt: 'Review',
    scope: { type: 'global' },
    model: 'claude-opus-5-5',
    effort: 'high'
  }
  const { mutation } = TerminalQuickCommandsUpdate.parse({ mutation: { type: 'upsert', command } })
  expect(mutation).toEqual({ type: 'upsert', command })
  expect(parseNormalizedTerminalQuickCommands([command])).toEqual([command])
  expect(parseNormalizedTerminalQuickCommands([{ ...command, unexpected: true }])).toBeNull()
})
