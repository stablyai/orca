import { expect, it } from 'vitest'
import {
  findLatestAgentShellCommandResponse,
  isSameAgentShellReply,
  nextAgentShellCommand,
  parseAgentShellCommandLine
} from './agent-shell-command-selection'

const RULE = '─'.repeat(80)

// Rows captured from Claude Code 2.1.358; its input box and footer follow every transcript.
function claudeScreen(transcript: string[], input = '❯', footer = '  ! for shell mode') {
  return [...transcript, RULE, input, RULE, footer].map((text, row) => ({ row, text }))
}

function offeredCommands(lines: { row: number; text: string }[]): string[] {
  return findLatestAgentShellCommandResponse(lines)?.commands.map((line) => line.command) ?? []
}

const REPLY = [
  '❯ how do I sign in?',
  '',
  '  ! quoted in my question',
  '',
  '⏺ Run these yourself:',
  '',
  '  ! echo a',
  '',
  '  - ! echo b',
  '',
  '  1. ! echo c'
]

it('reads `! cmd` lines an agent wrote, not the column-0 turns a user ran', () => {
  expect(parseAgentShellCommandLine('⏺ `! gh auth login`')).toBe('! gh auth login')
  expect(parseAgentShellCommandLine('  !\u00a0 gh auth login')).toBe('! gh auth login')
  expect(parseAgentShellCommandLine('  Run ! gh auth login')).toBeNull()
  expect(parseAgentShellCommandLine('❯ ! typed by the user')).toBeNull()
  expect(parseAgentShellCommandLine('!  gh auth login')).toBeNull()
})

it('offers only the reply’s commands, not the input box, its footer, user text or tool output', () => {
  const footer = '  ! search-console needs sign-in · /mcp · ↓ to see all'
  expect(offeredCommands(claudeScreen(REPLY))).toEqual(['! echo a', '! echo b', '! echo c'])
  expect(offeredCommands(claudeScreen(REPLY, '❯ draft text', footer))).toEqual([
    '! echo a',
    '! echo b',
    '! echo c'
  ])
  expect(offeredCommands(claudeScreen(['❯ hi', '⏺ Hello.'], '!  echo a! echo b', footer))).toEqual(
    []
  )
  // Sent, but not answered yet: the previous reply stays the target.
  const unanswered = ['❯ explain this', '', '  ! echo user']
  expect(offeredCommands(claudeScreen(unanswered))).toEqual([])
  expect(offeredCommands(claudeScreen([...REPLY, ...unanswered]))).toEqual([
    '! echo a',
    '! echo b',
    '! echo c'
  ])
  // An agent that marks neither replies nor its input box.
  expect(
    offeredCommands([
      { row: 0, text: '> q' },
      { row: 1, text: '  ! ls' }
    ])
  ).toEqual(['! ls'])
  const pushOutput = [
    '⏺ Bash(git push)',
    '  ⎿  To x',
    '      ! [rejected]  main -> main',
    '     error: failed'
  ]
  expect(offeredCommands(claudeScreen(['❯ push', ...pushOutput, '', '  ! git pull']))).toEqual([
    '! git pull'
  ])
  // A second agent started after the first one exited.
  const afterExit = [...claudeScreen(REPLY).map((line) => line.text), '$ codex', '› q', '• ! ls']
  expect(offeredCommands(afterExit.map((text, row) => ({ row, text })))).toEqual(['! ls'])
})

it('keeps walking a reply after a follow-up question and a command the user ran under it', () => {
  const lines = claudeScreen([
    ...REPLY,
    '!  echo a',
    '  ⎿  a',
    '❯ what does b do?',
    '⏺ It prints b.',
    '!  echo b',
    '  ⎿  b'
  ])
  const response = findLatestAgentShellCommandResponse(lines)
  expect(response?.boundary).toEqual({ row: 0, text: '❯ how do I sign in?' })
  expect(nextAgentShellCommand(response!, new Set(['! echo a', '! echo b']))).toEqual({
    row: 10,
    command: '! echo c'
  })
  // Every command was inserted: start over.
  expect(
    nextAgentShellCommand(response!, new Set(['! echo a', '! echo b', '! echo c'])).command
  ).toBe('! echo a')
})

it('keeps a walk only while the same reply is newest, across scrolling, trimming and buffers', () => {
  const turn = { row: 40, text: '> question' }
  const moved = { row: 12, text: '> question' }
  const normal = { bufferType: 'normal', boundary: turn } as const
  const alternate = { bufferType: 'alternate', boundary: turn } as const
  const trimmed = { bufferType: 'normal', boundary: 'gone' } as const
  expect(isSameAgentShellReply(normal, 'normal', turn)).toBe(true)
  // A marker follows its row in the normal buffer, so another row is another turn with the same text.
  expect(isSameAgentShellReply(normal, 'normal', moved)).toBe(false)
  expect(isSameAgentShellReply(trimmed, 'normal', null)).toBe(true)
  expect(isSameAgentShellReply(trimmed, 'normal', turn)).toBe(false)
  // A full-screen TUI scrolls by repainting: the turn changes rows, then leaves the screen.
  expect(isSameAgentShellReply(alternate, 'alternate', moved)).toBe(true)
  expect(isSameAgentShellReply(alternate, 'alternate', null)).toBe(true)
  expect(isSameAgentShellReply(alternate, 'alternate', { row: 40, text: '> other' })).toBe(false)
  expect(isSameAgentShellReply(alternate, 'normal', turn)).toBe(false)
})
