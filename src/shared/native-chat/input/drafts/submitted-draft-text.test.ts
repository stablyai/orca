import { describe, expect, it } from 'vitest'
import { textLeftAfterSubmission } from './submitted-draft-text'

describe('textLeftAfterSubmission', () => {
  it('keeps an inserted emoji whole when it shares a high surrogate with the sent text', () => {
    expect(textLeftAfterSubmission('🐱😀 hi', '😀 hi')).toEqual({ text: '🐱', from: 0, to: 2 })
  })
})
