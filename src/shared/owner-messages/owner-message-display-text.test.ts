import { describe, expect, it } from 'vitest'
import { ownerMessageDisplayText } from './owner-message-display-text'

describe('ownerMessageDisplayText', () => {
  it('keeps an indented code block and its indentation', () => {
    const code = '    if ready:\n        deploy()'
    expect(ownerMessageDisplayText(code)).toBe(code)
    expect(ownerMessageDisplayText(`\n${code}`)).toContain(code)
  })
})
