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

it('keeps bracketed words inside inline link labels without leaking the destination', () => {
  expect(
    markdownPlainLine(
      String.raw`## [Release [draft]](https://example.test/releases) and [Roadmap \[Q1\]](https://example.test/plan)`
    )
  ).toBe('Release [draft] and Roadmap [Q1]')
})

it('keeps backslashes in a label that holds no escaped bracket', () => {
  expect(markdownPlainLine(String.raw`Open [\\server\share](file://server/share) now`)).toBe(
    String.raw`Open \\server\share now`
  )
})

it('keeps only the label of a link or image nested in a label', () => {
  expect(markdownPlainLine('[![CI](badge.svg)](https://ci) passing')).toBe('CI passing')
  expect(markdownPlainLine('[a [b](u) c](v)')).toBe('a b c')
})

it('keeps only the label of an angle-bracket link with spaces, parens, or escaped >', () => {
  expect(markdownPlainLine('[doc](</tmp/a)b.md>) ok')).toBe('doc ok')
  expect(markdownPlainLine('[doc](</tmp/a(b.md>) and [ok](https://example.com)')).toBe('doc and ok')
  expect(markdownPlainLine('[report](<file:///tmp/my dir/v(1).pdf>)')).toBe('report')
  expect(markdownPlainLine(String.raw`[doc](</tmp/a\>b.md>) ok`)).toBe('doc ok')
  expect(markdownPlainLine('[doc](</tmp/a(b.md> "My Title") ok')).toBe('doc ok')
  expect(markdownPlainLine('[doc](<>)')).toBe('doc')
})
