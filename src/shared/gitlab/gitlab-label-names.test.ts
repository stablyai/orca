import { describe, expect, it } from 'vitest'
import { isGitLabLabelFilter, normalizeGitLabLabelNames } from './gitlab-label-names'

describe('GitLab label filter', () => {
  it('keeps only names that reach GitLab unchanged, once each, and refuses any other request', () => {
    const requested = [
      'bug',
      'bug',
      'Bug',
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
      '\uD800',
      'priority::1'
    ]
    expect(normalizeGitLabLabelNames(requested)).toEqual(['bug', 'Bug', 'priority::1'])
    expect(isGitLabLabelFilter(requested)).toBe(false)
    expect(isGitLabLabelFilter(['bug', 'Bug', 'priority::1'])).toBe(true)
  })
})
