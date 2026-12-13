import { expect, it } from 'vitest'
import { markdownPlainLine } from './markdown-plain-line'

it('keeps the content of a multi-backtick code span and its inner backticks', () => {
  expect(markdownPlainLine('Use `` `git status` `` to check')).toBe('Use `git status` to check')
})

it('keeps marks inside a multi-backtick code span literal', () => {
  expect(markdownPlainLine('Fix ``*foo*`` and ``__bar__`` in markdown')).toBe(
    'Fix *foo* and __bar__ in markdown'
  )
  expect(markdownPlainLine('Render ``[docs](https://example.com)`` literally')).toBe(
    'Render [docs](https://example.com) literally'
  )
})

it('still reads a single-backtick span and strips one padding space', () => {
  expect(markdownPlainLine('Run `npm test` now')).toBe('Run npm test now')
  expect(markdownPlainLine('Use ` spaced ` out')).toBe('Use spaced out')
})

it('strips one padding space from each side of a multi-backtick span', () => {
  expect(markdownPlainLine('A `` code `` b')).toBe('A code b')
  // A span of spaces only keeps them: CommonMark strips padding only when the content is not all spaces.
  expect(markdownPlainLine('A ``   `` b')).toBe('A     b')
})

it('keeps unmatched backtick runs literal', () => {
  expect(markdownPlainLine('Run `npx tsc now')).toBe('Run `npx tsc now')
  // A two-tick run without a two-tick closer stays literal even though a single tick follows it.
  expect(markdownPlainLine('Type ``x` to escape')).toBe('Type ``x` to escape')
})

it('reads single and multi-backtick spans in one line', () => {
  expect(markdownPlainLine('Use `a` then ``*b*`` end')).toBe('Use a then *b* end')
})
