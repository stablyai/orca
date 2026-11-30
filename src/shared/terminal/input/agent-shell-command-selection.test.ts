import { expect, it } from 'vitest'
import {
  parseAgentShellCommandLine,
  selectAgentShellCommand
} from './agent-shell-command-selection'

it('reads only line-leading `! cmd` text, normalizing NBSP padding so echoes compare equal', () => {
  expect(parseAgentShellCommandLine('⏺ `! gh auth login`')).toBe('! gh auth login')
  expect(parseAgentShellCommandLine('!  gh auth login')).toBe('! gh auth login')
  expect(parseAgentShellCommandLine('Run ! gh auth login')).toBeNull()
  expect(parseAgentShellCommandLine('❯ ! typed by the user')).toBeNull()
})

it('walks the newest response top to bottom and restarts for a newer response', () => {
  const lines = [
    '> first question',
    '  ! old command',
    '> second question',
    '  ! step one',
    '  ! step two',
    '! step one',
    '> thanks'
  ].map((text, row) => ({ row, text }))
  const first = selectAgentShellCommand(lines, null)
  expect(first).toEqual({ command: '! step one', responseKey: '2:> second question', row: 3 })
  const second = selectAgentShellCommand(lines, {
    responseKey: '2:> second question',
    insertedCommands: new Set(['! step one'])
  })
  expect(second?.command).toBe('! step two')
  expect(
    selectAgentShellCommand(lines, {
      responseKey: '0:> first question',
      insertedCommands: new Set(['! step one', '! step two'])
    })?.command
  ).toBe('! step one')
})
