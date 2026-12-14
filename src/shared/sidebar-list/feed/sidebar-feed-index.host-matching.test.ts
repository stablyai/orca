import { describe, expect, it } from 'vitest'
import type { Repo } from '../../repository/repo-types'
import { createHostMatchingRepoOf, resolveHostMatchingGroupRepo } from './sidebar-feed-index'

const repo = (id: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  path: `/r/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  ...extra
})

describe('createHostMatchingRepoOf', () => {
  it('keeps a stamped host without a registration unknown even when another host has the same id', () => {
    const local = repo('R', { projectGroupId: 'A' })
    const repoMap = new Map([['R', local]])
    const repoOf = createHostMatchingRepoOf([local], repoMap)
    expect(repoOf({ repoId: 'R', hostId: 'runtime:E' })).toBeUndefined()
    expect(repoOf({ repoId: 'R' })).toBe(local)
  })

  it('resolves nested SSH workspaces through their runtime owner registration', () => {
    const nested = repo('R', {
      executionHostId: 'runtime:E',
      connectionId: 'S',
      projectGroupId: 'A'
    })
    const repoMap = new Map([['R', nested]])
    const repoOf = createHostMatchingRepoOf([nested], repoMap)
    expect(
      repoOf({
        repoId: 'R',
        hostId: 'ssh:S',
        runtimeOwnerEnvironmentId: 'E'
      })?.projectGroupId
    ).toBe('A')
    expect(
      repoOf({
        repoId: 'R',
        hostId: 'ssh:other',
        runtimeOwnerEnvironmentId: 'E'
      })
    ).toBeUndefined()
  })
})

describe('resolveHostMatchingGroupRepo', () => {
  it('does not fall back to another host when repoOf returns undefined', () => {
    const local = repo('R', { projectGroupId: 'A' })
    const repoMap = new Map([['R', local]])
    expect(
      resolveHostMatchingGroupRepo(
        { repoId: 'R', hostId: 'runtime:E' },
        { repoMap, repoOf: () => undefined }
      )
    ).toBeUndefined()
  })

  it('uses repoMap only when no host-matching resolver was supplied', () => {
    const local = repo('R', { projectGroupId: 'A' })
    const repoMap = new Map([['R', local]])
    expect(resolveHostMatchingGroupRepo({ repoId: 'R' }, { repoMap })).toBe(local)
  })
})
