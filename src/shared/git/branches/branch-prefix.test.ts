import { describe, expect, it } from 'vitest'
import { getBranchPrefixIssue } from './branch-prefix'

describe('getBranchPrefixIssue Windows trailing dot validation', () => {
  it('rejects a trailing dot in any segment on Windows or unknown hosts, while allowing it on POSIX', () => {
    for (const prefix of ['team.', 'team./feat', 'org/v1./wip']) {
      expect(getBranchPrefixIssue(prefix, 'win32')).toBe('invalid-characters')
      expect(getBranchPrefixIssue(prefix, null)).toBe('invalid-characters')
      expect(getBranchPrefixIssue(prefix, 'darwin')).toBeNull()
      expect(getBranchPrefixIssue(prefix, 'linux')).toBeNull()
    }
    expect(getBranchPrefixIssue('v1.2/feat', 'win32')).toBeNull()
  })
})
