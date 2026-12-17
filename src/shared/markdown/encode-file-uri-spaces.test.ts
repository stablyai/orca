import { expect, it } from 'vitest'
import { encodeMarkdownFileUriSpaces } from './encode-file-uri-spaces'

it('encodes raw spaces in file: link destinations while preserving parens, fragments, and titles', () => {
  expect(
    encodeMarkdownFileUriSpaces(
      'See [plan](file:///Users/gzy/Documents/项目重构 2/my note (1).md#L10) and [win](file:///C:/my docs/a.ts "Doc title").'
    )
  ).toBe(
    'See [plan](file:///Users/gzy/Documents/项目重构%202/my%20note%20(1).md#L10) and [win](file:///C:/my%20docs/a.ts "Doc title").'
  )
})

it('skips fenced code blocks, inline code spans, and non-file links', () => {
  const input = [
    '```markdown',
    '[code](file:///Users/gzy/Documents/项目重构 2/a.md)',
    '```',
    'Inline `[inline](file:///Users/gzy/Documents/项目重构 2/b.md)` and [web](https://example.com/a b) and [ok](file:///Users/gzy/项目重构%202/c.md).'
  ].join('\n')

  expect(encodeMarkdownFileUriSpaces(input)).toBe(input)
})
