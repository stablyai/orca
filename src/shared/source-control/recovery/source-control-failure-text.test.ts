import { describe, expect, it } from 'vitest'
import { truncatePromptText } from './source-control-failure-text'

// Regression: a cut landing inside an astral character left a lone surrogate in the
// agent prompt, which is not valid Unicode and serializes as a \ud83d-style escape.
describe('truncatePromptText', () => {
  it('never splits a surrogate pair at the head or tail cut', () => {
    expect(truncatePromptText(`123456\u{1F600}${'x'.repeat(30)}`, 20)).toBe(
      `123456\n[...18 characters omitted...]\n${'x'.repeat(13)}`
    )
    expect(truncatePromptText(`${'y'.repeat(20)}\u{1F600}${'z'.repeat(12)}`, 20)).toBe(
      `${'y'.repeat(7)}\n[...14 characters omitted...]\n${'z'.repeat(12)}`
    )
  })

  it('returns short text unchanged and keeps the head/tail split', () => {
    expect(truncatePromptText('short \u{1F600}', 20)).toBe('short \u{1F600}')
    expect(truncatePromptText('a'.repeat(40), 20)).toBe(
      `${'a'.repeat(7)}\n[...20 characters omitted...]\n${'a'.repeat(13)}`
    )
  })
})
