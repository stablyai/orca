import { describe, expect, it } from 'vitest'
import {
  formatTerminalWordSeparatorForEditing,
  isTerminalWordSeparator,
  parseTerminalWordSeparatorDraft
} from './terminal-word-separator'

describe('terminal word separator editing round-trip', () => {
  it('round-trips every stored separator set through the editable form', () => {
    const stored = ' ()[]{}\',"`\t\n\\-'
    expect(parseTerminalWordSeparatorDraft(formatTerminalWordSeparatorForEditing(stored))).toBe(
      stored
    )
  })

  it('reads \\t as a tab, so the letter t never becomes a separator', () => {
    const parsed = parseTerminalWordSeparatorDraft(' ()\\t')
    expect(parsed).toBe(' ()\t')
    expect(isTerminalWordSeparator('t', parsed)).toBe(false)
    expect(isTerminalWordSeparator('\t', parsed)).toBe(true)
  })

  it('keeps a lone trailing backslash literal', () => {
    expect(parseTerminalWordSeparatorDraft(' \\')).toBe(' \\')
  })
})
