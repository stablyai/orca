import { expect, it } from 'vitest'
import { readFreebuffScreenStatus } from './freebuff-screen-status'

const readBar = (...rows: string[]) =>
  readFreebuffScreenStatus(
    [
      ...rows,
      '╭──────────────────────────────────╮',
      '│  Enter a coding task             │',
      '╰──────────────────────────────────╯',
      ' DeepSeek V4.1 Flash · /tmp/repo · /model to change · Chat: Fix session status'
    ],
    true
  )

it.each([
  ['untimed', [' ⎘ • 13m 52s • △▽', ' 260.6K (25%)                  ✕ End session']],
  ['last minutes', [' Use ■ Esc to interrupt.', ' 4:59 left · 13.3K (1%)        ✕ End session']],
  ['no label', ['', '                               ✕ End session']],
  ['narrow pane', ['                      ✕ End session', ' 4:59 left · 260.']],
  ['narrow pane without a label', ['                      ✕ End session', '']]
])('reads the idle control as done: %s', (_name, rows) => {
  expect(readBar(...rows)).toEqual({ state: 'done' })
})

it.each([
  [' to stop early, click ✕ End session', ' Copied to clipboard'],
  [' The command prints End session', ''],
  [' ⎘ • 13m 52s • △▽', ' 260.6K (25%)']
])('does not end a turn on conversation text: %s', (...rows) => {
  expect(readBar(...rows)).toBeNull()
})

it('keeps a running turn working', () => {
  expect(readBar(' ✕ End session', ' working...                 5m 47s  ■ Esc')).toEqual({
    state: 'working'
  })
})
