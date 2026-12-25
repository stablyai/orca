import { describe, expect, it } from 'vitest'
import { shownConnectorName } from './connector-file-line'

describe('shownConnectorName', () => {
  it('does not leave a lone high surrogate when the limit lands inside an astral letter', () => {
    const name = `${'a'.repeat(63)}\u{20BB7}b`
    expect(shownConnectorName(name)).toBe('a'.repeat(63))
  })
})
