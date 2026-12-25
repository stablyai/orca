import { expect, it } from 'vitest'
import { selectForegroundProcessCandidate } from './foreground-process-selection'

// OpenClaude's launcher keeps its argv, while the process it starts retitles itself to a bare name.
it.each([
  ['node /opt/homebrew/bin/openclaude -p hi', 'openclaude', null],
  ['node /opt/homebrew/bin/openclaude', 'openclaude', 'openclaude'],
  ['node /opt/homebrew/bin/openclaude -p hi', 'openclaude --model fast', 'openclaude'],
  [
    'node /opt/homebrew/bin/openclaude --prefill Fix the build: mkdir -p dist fails',
    'openclaude',
    'openclaude'
  ],
  ['node /opt/homebrew/bin/openclaude why does -p fail', 'openclaude', 'openclaude']
])('selects through the launcher %s above %s', (launcher, inner, agent) => {
  const rows = [
    { pid: 10, ppid: 1, command: '-zsh', depth: 0, stat: 'Ss' },
    { pid: 11, ppid: 10, command: launcher, depth: 1, stat: 'S+' },
    { pid: 12, ppid: 11, command: inner, depth: 2, stat: 'S+' }
  ]
  expect(selectForegroundProcessCandidate(rows)?.recognized.agent ?? null).toBe(agent)
})
