import { expect, it } from 'vitest'
import { RunningTerminalCommand } from './long-running-command'

function tookAlternateScreen(...chunks: string[]): boolean {
  const command = new RunningTerminalCommand()
  for (const chunk of chunks) {
    command.noteOutput(chunk)
  }
  return command.finish().alternateScreen === true
}

it('reads alternate-screen enables whole, among other modes, and split anywhere across chunks', () => {
  expect(tookAlternateScreen('out\x1b[?1;1047;25h')).toBe(true)
  expect(tookAlternateScreen('\x1b[?47h')).toBe(true)
  const enable = 'out\x1b[?25;1049hmore'
  for (let at = 1; at < enable.length; at++) {
    expect(tookAlternateScreen(enable.slice(0, at), enable.slice(at))).toBe(true)
  }
  expect(tookAlternateScreen(...enable)).toBe(true)

  expect(tookAlternateScreen('\x1b[?1049l\x1b[?2004h\x1b[?10490h')).toBe(false)
  expect(tookAlternateScreen('\x1b[?10', 'x49h')).toBe(false)
  expect(tookAlternateScreen('49h')).toBe(false)
})
