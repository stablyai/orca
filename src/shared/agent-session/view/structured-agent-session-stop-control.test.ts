import { expect, it } from 'vitest'
import { commandStopEnds } from './structured-agent-session-stop-control'

it('names a command only to a host that takes it, and ends the turn everywhere else', () => {
  expect(commandStopEnds('supported', 'claude')).toBe('command')
  expect(commandStopEnds('supported', 'codex')).toBe('command')
  // An older host refuses the whole request, so its Stop would do nothing.
  expect(commandStopEnds('unsupported', 'claude')).toBe('turn')
  expect(commandStopEnds('unknown', 'codex')).toBe('turn')
  expect(commandStopEnds('supported', 'opencode')).toBe('turn')
})
