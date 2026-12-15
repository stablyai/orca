import { describe, expect, it } from 'vitest'
import { programStatusDisplayText } from './facet'

describe('programStatusDisplayText', () => {
  it('does not split a surrogate pair at the 400-unit budget', () => {
    // The high surrogate sits at index 398, the last unit a raw slice(0, 399) keeps.
    expect(programStatusDisplayText(`${'a'.repeat(398)}🔥tail`)).toBe(`${'a'.repeat(398)}…`)
  })
})
