import { expect, it } from 'vitest'
import { markdownPlainLine } from './markdown-plain-line'

it('keeps literal content and inner backticks inside multi-backtick code spans', () => {
  expect(markdownPlainLine('Use `` `git status` `` to check')).toBe('Use `git status` to check')
  expect(markdownPlainLine('Fix ``*foo*`` and ``__bar__`` in markdown')).toBe(
    'Fix *foo* and __bar__ in markdown'
  )
  expect(markdownPlainLine('Render ``[docs](https://example.com)`` literally')).toBe(
    'Render [docs](https://example.com) literally'
  )
  expect(markdownPlainLine('Wrap ``` ``code`` ``` carefully')).toBe('Wrap ``code`` carefully')
  expect(markdownPlainLine('Keep ``unmatched and `closed` ok')).toBe(
    'Keep ``unmatched and closed ok'
  )
})

it('strips one space of padding from single-backtick code spans', () => {
  expect(markdownPlainLine('Run ` ls ` now')).toBe('Run ls now')
})
