import { expect, it } from 'vitest'
import { isGitLabLabelFilter } from './gitlab-label-names'

it('accepts only label lists that reach GitLab exactly as sent', () => {
  const refusedNames = [
    ' padded',
    'a,b',
    'a\nb',
    'None',
    'any',
    'No Label',
    'team::*',
    '',
    7,
    '界'.repeat(230),
    '\uD800'
  ]
  expect(refusedNames.filter((name) => isGitLabLabelFilter([name]))).toEqual([])
  expect(isGitLabLabelFilter(['bug', 'bug'])).toBe(false)
  expect(isGitLabLabelFilter(['bug', 'Bug', 'priority::1'])).toBe(true)
  // 1024 + "%2C" + 1021 encoded characters is exactly the 2048 limit.
  expect(isGitLabLabelFilter(['a'.repeat(1024), 'b'.repeat(1021)])).toBe(true)
  expect(isGitLabLabelFilter(['a'.repeat(1024), 'b'.repeat(1022)])).toBe(false)
})
