import { describe, expect, it } from 'vitest'

import type { PRComment } from '../../github/comments/comment-types'
import { buildPRCommentsResolutionPrompt } from './pr-comments-resolution-prompt'

function comment(id: number, overrides: Partial<PRComment>): PRComment {
  return {
    id,
    author: 'reviewer',
    authorAvatarUrl: '',
    body: `note ${id}`,
    createdAt: '2026-12-07T10:00:00Z',
    url: '',
    path: 'app.ts',
    line: 10,
    ...overrides
  }
}

describe('buildPRCommentsResolutionPrompt', () => {
  it('tells the agent which side a thread line counts', () => {
    const left = comment(1, { threadId: 'T_left', diffSide: 'LEFT' })
    const plain = comment(2, { threadId: 'T_plain' })
    const prompt = buildPRCommentsResolutionPrompt({
      reviewKind: 'PR',
      reviewNumber: 7,
      reviewTitle: 'title',
      reviewUrl: 'https://example.invalid/pr/7',
      groups: [
        { kind: 'thread', threadId: 'T_left', root: left, replies: [] },
        { kind: 'thread', threadId: 'T_plain', root: plain, replies: [] }
      ]
    })

    const payload: {
      selectedCommentGroups: { root: { id: number; diffSide?: string } }[]
    } = JSON.parse(prompt.slice(prompt.indexOf('{'), prompt.lastIndexOf('}') + 1))
    expect(payload.selectedCommentGroups.map(({ root }) => [root.id, root.diffSide])).toEqual([
      [1, 'LEFT'],
      [2, undefined]
    ])
  })
})
