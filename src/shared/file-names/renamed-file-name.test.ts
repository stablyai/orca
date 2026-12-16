import { expect, it } from 'vitest'
import { renamedFileName } from './renamed-file-name'

it.each([
  [' Notes.md', ' Notes.md', null],
  ['Notes.md', ' Notes.md', 'Notes.md'],
  [' Notes2.md ', ' Notes.md', 'Notes2.md'],
  ['   ', 'Notes.md', null]
])('commits %j over %j as %j', (typed, currentName, expected) => {
  expect(renamedFileName(typed, currentName)).toBe(expected)
})
