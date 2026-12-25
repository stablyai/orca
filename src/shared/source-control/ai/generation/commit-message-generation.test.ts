import { describe, expect, it } from 'vitest'
import {
  buildCommitMessagePrompt,
  formatCommitHistoryFromGitLog
} from './commit-message-generation'

describe('buildCommitMessagePrompt', () => {
  it('keeps an emoji straddling the section cap whole', () => {
    const prompt = buildCommitMessagePrompt(
      { branch: 'main', stagedSummary: 'M file.ts', stagedPatch: 'diff' },
      `${'x'.repeat(3_999)}😀 tail`
    )

    expect(prompt.isWellFormed()).toBe(true)
    expect(prompt).toContain(`${'x'.repeat(3_999)}\n\n[truncated: 7 characters omitted]`)
  })

  it('keeps an emoji straddling the staged diff cap whole', () => {
    const prompt = buildCommitMessagePrompt(
      {
        branch: 'main',
        stagedSummary: 'M file.ts',
        stagedPatch: `${'x'.repeat(59)}😀${'y'.repeat(100)}`
      },
      '',
      100
    )

    expect(prompt.isWellFormed()).toBe(true)
    expect(prompt).toContain(`${'x'.repeat(59)}\n...(diff truncated, 102 bytes omitted)\n`)
  })
})

describe('formatCommitHistoryFromGitLog', () => {
  it('parses NUL-delimited commits with multi-line bodies, CRLF, and literal separators', () => {
    const raw = [
      'feat(git): second commit\r\n\r\nIncludes --- and {stagedPatch} literally.\r\n',
      'fix: first commit\n\nBody line 1\nBody line 2\n',
      ''
    ].join('\0')

    expect(formatCommitHistoryFromGitLog(raw)).toBe(
      'feat(git): second commit\n\nIncludes --- and {stagedPatch} literally.\n\n---\n\nfix: first commit\n\nBody line 1\nBody line 2'
    )
  })

  it('caps output at whole commits and skips empty records', () => {
    const raw = ['   \n', 'feat: one\n', 'fix: two\n', 'chore: three\n', ''].join('\0')

    expect(formatCommitHistoryFromGitLog(raw, 24)).toBe('feat: one\n\n---\n\nfix: two')
    expect(formatCommitHistoryFromGitLog('\0 \n \0')).toBe('')
  })

  it('clips an oversized first commit with an ellipsis without splitting a surrogate pair', () => {
    const raw = `${'a'.repeat(16)}😀${'b'.repeat(20)}\0fix: older\0`
    const formatted = formatCommitHistoryFromGitLog(raw, 20)

    expect(formatted.isWellFormed()).toBe(true)
    expect(formatted).toBe('aaaaaaaaaaaaaaaa...')
  })
})
