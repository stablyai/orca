import { describe, expect, it } from 'vitest'
import {
  cleanGeneratedCommitMessage,
  cleanGeneratedText,
  excerptAgentFailureOutput,
  sanitizeAgentFailureDetail
} from './commit-message-agent-output'

const emoji = '\u{1F389}'

describe('generated text cleanup', () => {
  it('normalizes CRLF line endings decoded from jcode JSON envelopes', () => {
    const fenced = JSON.stringify({ text: '```text\r\nfix: handle CRLF\r\n```' })
    const multiline = JSON.stringify({ text: 'fix: handle CRLF\r\n\r\nKeep LF in body.' })

    expect(cleanGeneratedCommitMessage(fenced)).toBe('fix: handle CRLF')
    expect(cleanGeneratedCommitMessage(multiline)).toBe('fix: handle CRLF\n\nKeep LF in body.')
    expect(cleanGeneratedText(multiline, 'prose')).toBe('fix: handle CRLF\n\nKeep LF in body.')
  })

  it('strips enclosing fences that have horizontal whitespace on the fence lines', () => {
    for (const fence of [
      '``` \nfix: body\n```',
      '```text \t\nfix: body\n```',
      '``` text \nfix: body\n  ```'
    ]) {
      expect(cleanGeneratedCommitMessage(fence)).toBe('fix: body')
    }
    expect(cleanGeneratedCommitMessage('```foo bar\nkeep prose fence line\n```')).toBe(
      '```foo bar\nkeep prose fence line\n```'
    )
    expect(cleanGeneratedCommitMessage('```cmd``` inline\nkeep inline code span\n```')).toBe(
      '```cmd``` inline\nkeep inline code span\n```'
    )
  })
})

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
