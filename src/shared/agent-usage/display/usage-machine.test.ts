import { expect, it } from 'vitest'
import { isLocalUsageMachine, normalizeUsageMachine } from './usage-machine'

it('treats the saved Local selection as the desktop host, and never leaks it into remote usage', () => {
  expect(isLocalUsageMachine(normalizeUsageMachine('local'), false)).toBe(true)
  expect(isLocalUsageMachine(normalizeUsageMachine('runtime:build-server'), false)).toBe(false)
  expect(isLocalUsageMachine(null, false)).toBe(true)
  expect(isLocalUsageMachine(null, true)).toBe(false)
})
