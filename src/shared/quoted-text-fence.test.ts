import { describe, expect, it } from 'vitest'
import { inlineUntrusted } from './quoted-text-fence'

describe('inlineUntrusted', () => {
  it('drops an astral character the limit would split instead of leaving a lone surrogate', () => {
    expect(inlineUntrusted(`${'a'.repeat(9)}\u{1f389}bbbbb`, 10)).toBe('a'.repeat(9))
    expect(inlineUntrusted(`${'a'.repeat(9)}\u{1f389}bbbbb`, 11)).toBe(`${'a'.repeat(9)}\u{1f389}`)
  })
})
