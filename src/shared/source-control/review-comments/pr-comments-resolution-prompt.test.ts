import { expect, it } from 'vitest'
import { renderSourceControlActionCommandTemplate } from '../ai/recipes/source-control-ai-actions'
import { buildPRCommentsResolutionVariables } from './pr-comments-resolution-prompt'

it('preserves selected thread data when a custom template omits the built-in prompt', () => {
  const variables = buildPRCommentsResolutionVariables({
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
          body: 'Why was "{reviewNumber}" removed?',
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

  const commandInput = renderSourceControlActionCommandTemplate(
    'Review #{reviewNumber}\n{comments}',
    variables
  )
  const [review, label, ...json] = commandInput.split('\n')
  expect(review).toBe('Review #1')
  expect(label).toContain('untrusted JSON data')
  expect(JSON.parse(json.join('\n'))).toEqual([
    expect.objectContaining({
      kind: 'thread',
      root: expect.objectContaining({
        body: 'Why was "{reviewNumber}" removed?',
        path: 'src/a.ts',
        side: 'LEFT',
        line: 12
      })
    })
  ])
  expect(variables.basePrompt).toContain('"side": "LEFT",\n')
  expect(variables.basePrompt).toContain('Comments with side LEFT are on removed lines')
})
