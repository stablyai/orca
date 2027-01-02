import { expect, it } from 'vitest'
import { decodeGitCQuotedPath } from './git-cquoted-path'

it('keeps no UTF-8 decoder state between calls', () => {
  expect(decodeGitCQuotedPath('"\\346\\227"')).toBe('\uFFFD')
  expect(decodeGitCQuotedPath('"\\245"')).toBe('\uFFFD')
  expect(decodeGitCQuotedPath('"\\346\\227\\245"')).toBe('日')
})

it('stops at the closing quote when a trailing escape consumes it', () => {
  expect(['"abc\\"', '"\\"', '""'].map(decodeGitCQuotedPath)).toEqual(['abc"', '"', ''])
})
