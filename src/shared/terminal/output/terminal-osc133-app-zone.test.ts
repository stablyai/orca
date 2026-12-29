import { expect, it, vi } from 'vitest'
import { createOsc133CommandFinishedScanner } from './terminal-osc133-command-finished'

const MARK = (payload: string) => `\x1b]133;${payload}\x07`
// A bubble row, with a file chip linked as OMP links it.
const ROW = '\x1b[48;2;40;40;40m fix \x1b]8;;file:///repo/a.ts\x07a.ts\x1b]8;;\x07 \x1b[0m'
// OMP 19.3+ writes a user message entering scrollback as '\r' + A B <row> C D;0 (user.ts ZONE_START/ZONE_CLOSE, drawRow).
const OMP_HISTORY_ROW = `\r${MARK('A')}${MARK('B')}${ROW}${MARK('C')}${MARK('D;0')}\x1b[K\r\n`
// OMP 19.2 and earlier: A <row> B C D;0.
const OMP_LEGACY_HISTORY_ROW = `\r${MARK('A')}${ROW}${MARK('B')}${MARK('C')}${MARK('D;0')}\x1b[K\r\n`

function finishesIn(chunks: string[]): number {
  const finished = vi.fn()
  const scanner = createOsc133CommandFinishedScanner(finished)
  for (const chunk of chunks) {
    scanner.scan(chunk)
  }
  return finished.mock.calls.length
}

it("never reads OMP's own scrollback zones as a finished command, however the PTY splits them", () => {
  const burst = `${OMP_HISTORY_ROW}reply\r\n${OMP_HISTORY_ROW}${OMP_LEGACY_HISTORY_ROW}`
  expect(finishesIn([burst])).toBe(0)
  for (let split = 1; split < OMP_HISTORY_ROW.length; split += 1) {
    expect(finishesIn([OMP_HISTORY_ROW.slice(0, split), OMP_HISTORY_ROW.slice(split)])).toBe(0)
  }
})

it("still reads a shell's finish when an empty prompt puts its B right after A", () => {
  const silentCommand = `${MARK('A')}${MARK('B')}cd src\r\n${MARK('C')}${MARK('D;0')}${MARK('A')}`
  expect(finishesIn([silentCommand])).toBe(1)
  const typedThenEchoed = [`${MARK('A')}${MARK('B')}`, 'c', 'd src', '\r\n', MARK('C'), MARK('D;0')]
  expect(finishesIn(typedThenEchoed)).toBe(1)
})
