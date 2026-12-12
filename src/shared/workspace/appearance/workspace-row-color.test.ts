import { expect, it } from 'vitest'
import { normalizeWorkspaceRowColor, parseWorkspaceRowColorInput } from './workspace-row-color'

it('reads --color presets, hex and none into the stored form', () => {
  expect(
    ['red', ' Teal ', 'PINK', '#14B8A6', '#abc', 'none', 'None'].map(parseWorkspaceRowColorInput)
  ).toEqual(['#ef4444', '#14b8a6', '#ec4899', '#14b8a6', '#aabbcc', '', ''])
})

it('refuses words that are not a preset, hex without its #, and malformed hex', () => {
  expect(
    ['blurple', 'bad', 'faded', '14b8a6', '#12345', '#ggg', 'red-ish', '#14b8a6ff'].map(
      parseWorkspaceRowColorInput
    )
  ).toEqual([null, null, null, null, null, null, null, null])
})

it('keeps only #rrggbb when normalizing a stored row color', () => {
  expect(
    ['#EF4444', '#abc', 'not-a-color', '', 42, null, undefined].map(normalizeWorkspaceRowColor)
  ).toEqual(['#ef4444', '#aabbcc', undefined, undefined, undefined, undefined, undefined])
})
