import { describe, expect, it } from 'vitest'
import { formatRebaseBaseRef, isRemoteRebaseBaseRef } from './source-control-dropdown-labels'

describe('formatRebaseBaseRef', () => {
  it('drops the namespace of local and remote refs but keeps remote qualification', () => {
    expect(formatRebaseBaseRef('refs/remotes/origin/main')).toBe('origin/main')
    expect(formatRebaseBaseRef('remotes/origin/main')).toBe('origin/main')
    expect(formatRebaseBaseRef('refs/heads/main')).toBe('main')
    expect(formatRebaseBaseRef('origin/main')).toBe('origin/main')
  })
})

describe('isRemoteRebaseBaseRef', () => {
  it('accepts remote-qualified bases only', () => {
    expect(isRemoteRebaseBaseRef('refs/remotes/origin/main')).toBe(true)
    expect(isRemoteRebaseBaseRef('remotes/origin/main')).toBe(true)
    expect(isRemoteRebaseBaseRef('origin/main')).toBe(true)
    expect(isRemoteRebaseBaseRef('refs/heads/main')).toBe(false)
    expect(isRemoteRebaseBaseRef('refs/heads/feature/x')).toBe(false)
    expect(isRemoteRebaseBaseRef('main')).toBe(false)
    expect(isRemoteRebaseBaseRef(null)).toBe(false)
    expect(isRemoteRebaseBaseRef(undefined)).toBe(false)
  })
})
