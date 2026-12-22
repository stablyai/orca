import { expect, it } from 'vitest'
import {
  getGitLabCommentableNewLines,
  getGitLabContextLineOldNumber,
  getGitLabSingleCommentLine
} from './mr-inline-comment-position'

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

it('allows comments only on new-side lines GitLab shows in a hunk', () => {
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

  expect(getGitLabCommentableNewLines(diff)).toEqual([1, 2, 3, 4, 5, 6, 19])
  expect(getGitLabCommentableNewLines(undefined)).toEqual([])
  expect(getGitLabCommentableNewLines('Binary files differ')).toEqual([])
})

it('refuses a line range because GitLab would post it on the last line only', () => {
  expect(getGitLabSingleCommentLine({ lineNumber: 3 })).toBe(3)
  expect(getGitLabSingleCommentLine({ lineNumber: 3, startLine: 3 })).toBe(3)
  expect(getGitLabSingleCommentLine({ lineNumber: 3, startLine: 2 })).toBeNull()
})
