import { expect, it } from 'vitest'
import { isOpenCodeMode } from './agent-session-interaction-mode'

it('accepts OpenCode agent IDs up to the execution options boundary', () => {
  expect(isOpenCodeMode(`opencode:${'a'.repeat(503)}`)).toBe(true)
  expect(isOpenCodeMode(`opencode:${'a'.repeat(504)}`)).toBe(false)
  expect(isOpenCodeMode('opencode:')).toBe(false)
})
