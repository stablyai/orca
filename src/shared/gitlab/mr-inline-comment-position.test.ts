import { expect, it } from 'vitest'
import {
  getGitLabContextLineOldNumber,
  gitLabCommentAnchor,
  movedGitLabCommentLine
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

it('keeps an inline note on a unique addition when a push inserts another line above it', () => {
  const anchor = gitLabCommentAnchor('@@ -1 +1,2 @@\n price\n+total', 2)!
  expect(movedGitLabCommentLine('@@ -1 +1,3 @@\n price\n+tax\n+total', anchor)).toBe(3)
  expect(
    movedGitLabCommentLine('@@ -1 +1,4 @@\n price\n+tax\n+total\n+total', anchor)
  ).toBeUndefined()
  expect(movedGitLabCommentLine('@@ -9 +9,2 @@\n other\n+total', anchor)).toBeUndefined()
})

it('does not resolve a comment anchor to the line that replaced it', () => {
  const anchor = gitLabCommentAnchor('@@ -1 +1,2 @@\n price\n+total', 2)!
  expect(movedGitLabCommentLine('@@ -1 +1,2 @@\n price\n+tax', anchor)).toBeUndefined()
})
