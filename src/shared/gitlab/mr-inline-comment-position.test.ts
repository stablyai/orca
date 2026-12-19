import { expect, it } from 'vitest'
import { getGitLabContextLineOldNumber } from './mr-inline-comment-position'

it('maps only context rows to their old line across shifted hunks', () => {
  const diff = [
    '@@ -1,7 +1,6 @@',
    ' one',
    '-remove-a',
    '-remove-b',
    ' context-after-delete',
    '-old',
    '+replacement-a',
    '+replacement-b',
    ' context-after-replace',
    ' last',
    '@@ -20 +19 @@',
    ' tail',
    '\\ No newline at end of file',
    ''
  ].join('\n')

  expect(
    [1, 2, 3, 4, 5, 6, 7, 18, 19, 20].map((line) => getGitLabContextLineOldNumber(diff, line))
  ).toEqual([1, 4, undefined, undefined, 6, 7, undefined, undefined, 20, undefined])
})

it('ignores rows past the hunk count instead of reading a separator as context', () => {
  const diff = '@@ -1 +1 @@\n-before\n+after\n\n'

  expect(getGitLabContextLineOldNumber(diff, 2)).toBeUndefined()
})
