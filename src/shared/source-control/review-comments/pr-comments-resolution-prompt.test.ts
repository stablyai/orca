import { expect, it } from 'vitest'
import { buildPRCommentsResolutionPrompt } from './pr-comments-resolution-prompt'

it('tells the agent which side of the diff a review thread sits on', () => {
  const prompt = buildPRCommentsResolutionPrompt({
    reviewKind: 'PR',
    reviewNumber: 1,
    reviewTitle: 'title',
    reviewUrl: 'https://github.com/o/r/pull/1',
    groups: [
      {
        kind: 'thread',
        threadId: 'thread-1',
        root: {
          id: 1,
          author: 'reviewer',
          authorAvatarUrl: '',
          body: 'why was this removed?',
          createdAt: '2026-12-01T10:00:00Z',
          url: '',
          path: 'src/a.ts',
          threadId: 'thread-1',
          isResolved: false,
          side: 'LEFT',
          line: 12
        },
        replies: []
      }
    ]
  })

  expect(prompt).toContain('"side": "LEFT",\n')
  expect(prompt).toContain('Comments with side LEFT are on removed lines')
})
