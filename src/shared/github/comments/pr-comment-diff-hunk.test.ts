import { describe, expect, it } from 'vitest'
import { tailDiffHunk, threadDiffLines } from './pr-comment-diff-hunk'

describe('PR comment diff hunks', () => {
  it('normalizes CRLF to LF when forwarding the hunk tail', () => {
    expect(tailDiffHunk('@@ -1 +1 @@\r\n-old\r\n+new\r\n')).toBe('-old\n+new\n')
  })

  it('strips carriage returns from thread lines in a CRLF tail', () => {
    expect(threadDiffLines(' context\r\n-old\r\n+new', 2, 1)).toEqual([
      { index: 0, number: 1, sign: ' ', text: 'context' },
      { index: 1, number: null, sign: '-', text: 'old' },
      { index: 2, number: 2, sign: '+', text: 'new' }
    ])
  })

  it('preserves LF tails and the selected line range', () => {
    expect(tailDiffHunk('@@ -1 +1 @@\n-old\n+new\n')).toBe('-old\n+new\n')
    expect(threadDiffLines('-old\n+new', 1).map((line) => line.text)).toEqual(['new'])
  })
})
