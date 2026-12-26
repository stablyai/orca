import { expect, it } from 'vitest'
import { extractTerminalFileLinks } from './terminal-links'

it.each([
  ['app/(shop)', 'app/(shop)'],
  ['app/[slug]', 'app/[slug]'],
  ['find . -type d: ./app/(marketing)', './app/(marketing)'],
  ['(see app/(shop))', 'app/(shop)'],
  ['app/(shop))', 'app/(shop)'],
  ['(src/a.ts)', 'src/a.ts']
])('keeps a balanced path closer in %s', (lineText, pathText) => {
  expect(extractTerminalFileLinks(lineText).map((link) => link.pathText)).toEqual([pathText])
})

it('still trims the closer of a path line suffix for the line reader', () => {
  expect(extractTerminalFileLinks('src/a.cpp(12): error C2065')).toMatchObject([
    { pathText: 'src/a.cpp', line: 12 }
  ])
})
