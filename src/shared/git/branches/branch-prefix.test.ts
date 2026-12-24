import { expect, it } from 'vitest'
import { getBranchPrefixIssue } from './branch-prefix'

it('rejects a mid-segment trailing dot on Windows', () => {
  expect(getBranchPrefixIssue('team./feat', 'win32')).toBe('invalid-characters')
  expect(getBranchPrefixIssue('v1./wip/task', 'win32')).toBe('invalid-characters')
})

it('rejects a mid-segment trailing dot when the host platform is unknown', () => {
  expect(getBranchPrefixIssue('team./feat', null)).toBe('invalid-characters')
})

it('still rejects a prefix whose final segment ends in a dot on Windows', () => {
  expect(getBranchPrefixIssue('team.', 'win32')).toBe('invalid-characters')
  expect(getBranchPrefixIssue('team/wip.', 'win32')).toBe('invalid-characters')
})

it('allows trailing dots in any segment on POSIX', () => {
  expect(getBranchPrefixIssue('team.', 'darwin')).toBeNull()
  expect(getBranchPrefixIssue('team./feat', 'darwin')).toBeNull()
  expect(getBranchPrefixIssue('team./feat', 'linux')).toBeNull()
})

it('keeps ordinary multi-segment prefixes valid on Windows', () => {
  expect(getBranchPrefixIssue('team/feat', 'win32')).toBeNull()
  expect(getBranchPrefixIssue('v1.2/wip', 'win32')).toBeNull()
})
