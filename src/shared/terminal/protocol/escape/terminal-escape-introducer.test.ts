import { expect, it } from 'vitest'
import { findTerminalEscapeSequenceEnd } from './terminal-escape-introducer'

it.each([
  ['\x1b $B', 3],
  ['\x1b(', -1],
  ['\x1b $\x1b[2A', 2]
])('scans to the end of the intermediate ESC sequence in %j', (input, endIndex) => {
  expect(findTerminalEscapeSequenceEnd(input, 0, 'intermediate')).toBe(endIndex)
})
