import { describe, expect, it } from 'vitest'
import { isBranchNameValid } from './branch-switch-target'

describe('isBranchNameValid', () => {
  it('rejects HEAD, which git reserves, while accepting @ under refs/heads', () => {
    expect(isBranchNameValid('HEAD')).toBe(false)
    expect(isBranchNameValid('@')).toBe(true)
    expect(isBranchNameValid('head')).toBe(true)
    expect(isBranchNameValid('feature/HEAD')).toBe(true)
    expect(isBranchNameValid('HEAD-fix')).toBe(true)
  })
})
