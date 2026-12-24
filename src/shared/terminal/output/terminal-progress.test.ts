import { expect, it } from 'vitest'
import { createTerminalProgressScanner } from './terminal-progress'

const scanAll = (...chunks: string[]) => {
  const scanner = createTerminalProgressScanner()
  return chunks.map((chunk) => scanner.scan(chunk, -1))
}

it('reads each state, clamps the percentage and lets the last report win', () => {
  expect(
    scanAll(
      'x\x1b]9;4;1;42\x07y',
      '\x1b]9;4;1;250\x1b\\',
      '\x1b]9;4;2\x07',
      '\x1b]9;4;3;0\x07',
      '\x1b]9;4;4;10\x07',
      '\x1b]9;4;1;90\x07\x1b]9;4;0;\x07',
      'plain output'
    )
  ).toEqual([
    { state: 'normal', percent: 42 },
    { state: 'normal', percent: 100 },
    { state: 'error', percent: null },
    { state: 'indeterminate', percent: null },
    { state: 'paused', percent: 10 },
    null,
    undefined
  ])
})

it('joins a report split at every byte', () => {
  const report = '\x1b]9;4;1;42\x1b\\'
  for (let cut = 1; cut < report.length; cut += 1) {
    expect(scanAll(report.slice(0, cut), report.slice(cut))).toEqual([
      undefined,
      { state: 'normal', percent: 42 }
    ])
  }
})

it('ignores OSC 9 notifications, cancelled and unterminated reports without losing the next one', () => {
  expect(
    scanAll(
      '\x1b]9;42 tests passed\x07',
      '\x1b]9;4;1;5\x1b[0m',
      '\x1b]9;4;9;5\x07',
      `\x1b]9;4;1;${'9'.repeat(100)}`,
      '\x1b]9;4;1;7\x07'
    )
  ).toEqual([undefined, undefined, undefined, undefined, { state: 'normal', percent: 7 }])
})

it('clears at the command finish mark but keeps a report the next command makes after it', () => {
  const scanner = createTerminalProgressScanner()
  expect(scanner.scan('\x1b]9;4;1;60\x07\x1b]133;D;130\x07', 23)).toBeNull()
  expect(scanner.scan('\x1b]133;D;0\x07\x1b]9;4;1;5\x07', 10)).toEqual({
    state: 'normal',
    percent: 5
  })
})
