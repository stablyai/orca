import { expect, it } from 'vitest'
import { stripHtmlComments } from './html-comments'

// `--!>`, `<!-->` and `<!--->` are parse errors, but the comment still ends there.
it.each([
  ['a<!-- x --!>b', 'a b'],
  ['a<!-->b', 'a b'],
  ['a<!--->b', 'a b'],
  ['a<!-- x --!>b<!-- y -->c', 'a b c'],
  ['<code>a<!-- x --!>b</code>c', '<code>a b</code>c']
])('ends the comment and keeps what follows: %s', (text, expected) => {
  expect(stripHtmlComments(text)).toBe(expected)
})
