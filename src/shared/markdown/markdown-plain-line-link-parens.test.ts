import { expect, it } from 'vitest'
import { markdownPlainLine } from './markdown-plain-line'

it('keeps only the label of a link whose address holds parentheses', () => {
  expect(
    markdownPlainLine('See [Function](https://en.wikipedia.org/wiki/Function_(mathematics)) here.')
  ).toBe('See Function here.')
  expect(
    markdownPlainLine('[MSDN](https://msdn.microsoft.com/library/aa365247(v=vs.85).aspx) ok')
  ).toBe('MSDN ok')
  expect(markdownPlainLine('[notes](https://x.dev/a_(b)_c "Title") and ![c](c(1).png)')).toBe(
    'notes and c'
  )
})
