import { describe, expect, it } from 'vitest'

import type { PRComment } from './comment-types'
import { getPRInlineCommentPlacement } from './pr-inline-comment-placement'

function comment(overrides: Partial<PRComment>): PRComment {
  return {
    id: 1,
    author: 'reviewer',
    authorAvatarUrl: '',
    body: 'note',
    createdAt: '2026-12-07T10:00:00Z',
    url: '',
    path: 'app.ts',
    line: 12,
    ...overrides
  }
}

describe('getPRInlineCommentPlacement', () => {
  it('places a current right-side thread on its line', () => {
    expect(getPRInlineCommentPlacement(comment({ diffSide: 'RIGHT' }))).toEqual({
      path: 'app.ts',
      line: 12,
      startLine: undefined
    })
  })

  it('places a thread from a host that sends no side as before', () => {
    expect(getPRInlineCommentPlacement(comment({ startLine: 10 }))).toEqual({
      path: 'app.ts',
      line: 12,
      startLine: 10
    })
  })

  it.each([
    ['a left-side thread', { diffSide: 'LEFT' }],
    ['a multi-line left-side thread', { diffSide: 'LEFT', startLine: 10 }],
    ['an outdated thread', { diffSide: 'RIGHT', isOutdated: true }],
    ['a file-level comment', { line: undefined }]
  ] as const)('does not place %s inline', (_name, overrides) => {
    expect(getPRInlineCommentPlacement(comment(overrides))).toBeNull()
  })
})
