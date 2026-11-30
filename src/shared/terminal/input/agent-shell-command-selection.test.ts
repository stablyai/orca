import { expect, it } from 'vitest'
import {
  findLatestAgentShellCommandResponse,
  nextAgentShellCommand,
  parseAgentShellCommandLine
} from './agent-shell-command-selection'

it('reads only line-leading `! cmd` text, normalizing NBSP padding so echoes compare equal', () => {
  expect(parseAgentShellCommandLine('⏺ `! gh auth login`')).toBe('! gh auth login')
  expect(parseAgentShellCommandLine('!  gh auth login')).toBe('! gh auth login')
  expect(parseAgentShellCommandLine('Run ! gh auth login')).toBeNull()
  expect(parseAgentShellCommandLine('❯ ! typed by the user')).toBeNull()
})

it('takes the newest response with a command, split at column-0 user turns, and walks it', () => {
  const lines = [
    '> first question',
    '  ! old command',
    '> second question',
    '  ! step one',
    '  > an indented quote is not a user turn',
    '  ! step two',
    '! step one',
    '> thanks'
  ].map((text, row) => ({ row, text }))
  const response = findLatestAgentShellCommandResponse(lines)
  expect(response?.boundary).toEqual({ row: 2, text: '> second question' })
  expect(nextAgentShellCommand(response!, new Set())).toEqual({ row: 3, command: '! step one' })
  expect(nextAgentShellCommand(response!, new Set(['! step one']))?.command).toBe('! step two')
  expect(nextAgentShellCommand(response!, new Set(['! step one', '! step two']))).toBeNull()
})
