import { expect, it } from 'vitest'
import {
  findLatestAgentShellCommandResponse,
  isSameAgentShellReply,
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
  expect(response?.commands.map((line) => line.row)).toEqual([3, 5, 6])
  expect(nextAgentShellCommand(response!, new Set())).toEqual({ row: 3, command: '! step one' })
  expect(nextAgentShellCommand(response!, new Set(['! step one']))?.command).toBe('! step two')
  expect(nextAgentShellCommand(response!, new Set(['! step one', '! step two']))).toBeNull()
})

it('keeps a walk only while the same reply is newest, across scrolling, trimming and buffers', () => {
  const turn = { row: 40, text: '> question' }
  const remembered = { bufferType: 'normal', boundary: turn } as const
  // Scrolling moves the marker and the line together.
  expect(isSameAgentShellReply(remembered, 'normal', turn)).toBe(true)
  // A newer user turn starts a new walk, even with the same text.
  expect(isSameAgentShellReply(remembered, 'normal', { row: 90, text: '> question' })).toBe(false)
  // The remembered turn was trimmed and nothing newer exists: the same reply continues.
  expect(isSameAgentShellReply({ bufferType: 'normal', boundary: 'gone' }, 'normal', null)).toBe(
    true
  )
  // It was trimmed and a newer turn exists: new reply.
  expect(isSameAgentShellReply({ bufferType: 'normal', boundary: 'gone' }, 'normal', turn)).toBe(
    false
  )
  // A buffer without user turns is one reply.
  expect(isSameAgentShellReply({ bufferType: 'normal', boundary: null }, 'normal', null)).toBe(true)
  // Rows from the alternate buffer never match the normal buffer.
  expect(isSameAgentShellReply({ bufferType: 'alternate', boundary: turn }, 'normal', turn)).toBe(
    false
  )
})
