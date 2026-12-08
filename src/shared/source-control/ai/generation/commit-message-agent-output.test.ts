import { describe, expect, it } from 'vitest'
import {
  excerptAgentFailureOutput,
  sanitizeAgentFailureDetail
} from './commit-message-agent-output'

const emoji = '\u{1F389}'

describe('agent failure excerpts', () => {
  it('cuts before an astral character at excerpt and detail budgets', () => {
    const twoEnd = [
      `${'h'.repeat(99)}${emoji}more`,
      'second',
      'third',
      `${'t'.repeat(129)}${emoji}end`
    ]

    expect(excerptAgentFailureOutput('', `${'a'.repeat(239)}${emoji}tail`)).toBe(
      `${'a'.repeat(239)}…`
    )
    expect(excerptAgentFailureOutput('', twoEnd.join('\n'))).toBe(
      `${'h'.repeat(99)}… … ${'t'.repeat(129)}…`
    )
    expect(sanitizeAgentFailureDetail(`${'b'.repeat(239)}${emoji}tail`)).toBe(
      `${'b'.repeat(239)}...`
    )
  })

  it('drops a leading low surrogate when the tail scan window starts inside a pair', () => {
    const longLastLine = `head\n${emoji}${'e'.repeat(8191)}`

    expect(excerptAgentFailureOutput('', longLastLine)).toBe(
      `head ${emoji}${'e'.repeat(93)}… … ${'e'.repeat(130)}…`
    )
  })
})
