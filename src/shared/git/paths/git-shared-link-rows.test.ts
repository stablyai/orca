import { describe, expect, it } from 'vitest'
import { isAtOrInsideLink } from './git-shared-link-rows'

describe('isAtOrInsideLink', () => {
  it.each([
    ['the link itself', 'docs-local', true],
    ['a file inside the link', 'docs-local/f1.txt', true],
    ['a nested file inside the link', 'docs-local/a/b/f1.txt', true],
    ['the collapsed directory row of the link', 'docs-local/', true],
    ['a file inside a nested link', 'config/shared/a.txt', true],
    ['a sibling that shares the name as a prefix', 'docs-local2/x', false],
    ['a file that shares the name as a prefix', 'docs-local.txt', false],
    ['a file named like the link inside another directory', 'sub/docs-local/f1.txt', false],
    ['a sibling of a nested link', 'config/other.txt', false],
    ['an unrelated file', 'mine.txt', false]
  ])('%s: %s', (_label, gitPath, expected) => {
    expect(isAtOrInsideLink(gitPath, ['docs-local', 'config/shared'])).toBe(expected)
  })
})
