import { describe, expect, it } from 'vitest'
import { unsentPromptText } from './unsent-prompt-text'

describe('unsentPromptText', () => {
  it('keeps trailing spaces but drops surrounding newlines', () => {
    expect(unsentPromptText('@a.ts @b.ts ')).toBe('@a.ts @b.ts ')
    expect(unsentPromptText('\n> quote\n\n')).toBe('> quote')
    expect(unsentPromptText('  \n ')).toBe('')
  })
})
