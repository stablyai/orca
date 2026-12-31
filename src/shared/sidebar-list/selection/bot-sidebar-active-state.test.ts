import { describe, expect, it } from 'vitest'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import type { Worktree } from '../../worktree/types'
import {
  botWorkerLineHoldsActive,
  findActiveBotWorkerLine,
  resolveActiveSidebarWorkspace
} from './bot-sidebar-active-state'

function worktree(
  id: string,
  extra: Partial<Pick<Worktree, 'hostId' | 'runtimeOwnerEnvironmentId'>> = {}
): Pick<Worktree, 'id' | 'hostId' | 'runtimeOwnerEnvironmentId'> {
  return {
    id,
    hostId: 'local',
    ...extra
  }
}

describe('findActiveBotWorkerLine', () => {
  it('matches a direct worker worktree and nested descendants with cycle protection', () => {
    const root = worktree('repo-1::/worker-root')
    const child = worktree('repo-1::/worker-child')
    const grandchild = worktree('repo-1::/worker-grandchild')
    const children = new Map<string, readonly ReturnType<typeof worktree>[]>([
      [getWorktreeHostIdentity(root), [child]],
      [getWorktreeHostIdentity(child), [grandchild, root]]
    ])

    expect(
      findActiveBotWorkerLine([root], children, { worktreeId: root.id, hostId: 'local' })
    ).toBe(root)
    expect(
      findActiveBotWorkerLine([root], children, { worktreeId: grandchild.id, hostId: 'local' })
    ).toBe(root)
    expect(
      findActiveBotWorkerLine([root], children, {
        worktreeId: 'repo-1::/unrelated',
        hostId: 'local'
      })
    ).toBeUndefined()
    expect(
      findActiveBotWorkerLine([root], children, { worktreeId: null, hostId: null })
    ).toBeUndefined()
  })

  it('distinguishes Mac local and paired-server hosts with identical worktree ids', () => {
    const localWorker = worktree('repo-1::/shared-branch', { hostId: 'local' })
    const remoteWorker = worktree('repo-1::/shared-branch', { hostId: 'runtime:env-alpha' })
    const sshBackedWorker = worktree('repo-1::/ssh-branch', {
      hostId: 'ssh:alpha',
      runtimeOwnerEnvironmentId: 'env-alpha'
    })
    const empty = new Map<string, readonly ReturnType<typeof worktree>[]>()

    expect(
      botWorkerLineHoldsActive(localWorker, empty, {
        worktreeId: 'repo-1::/shared-branch',
        hostId: 'runtime:env-alpha'
      })
    ).toBe(false)
    expect(
      botWorkerLineHoldsActive(remoteWorker, empty, {
        worktreeId: 'repo-1::/shared-branch',
        hostId: 'runtime:env-alpha'
      })
    ).toBe(true)
    expect(
      botWorkerLineHoldsActive(sshBackedWorker, empty, {
        worktreeId: 'repo-1::/ssh-branch',
        hostId: 'runtime:env-alpha'
      })
    ).toBe(true)
  })
})

describe('resolveActiveSidebarWorkspace', () => {
  it('returns an empty selection without invoking lookup when worktreeId is null', () => {
    let called = false
    expect(
      resolveActiveSidebarWorkspace(null, 'local', () => {
        called = true
        return 'local'
      })
    ).toEqual({ worktreeId: null, hostId: null })
    expect(called).toBe(false)
  })

  it('keeps an explicit execution host without invoking lookup', () => {
    let called = false
    expect(
      resolveActiveSidebarWorkspace('repo-1::/shared-branch', 'runtime:env-alpha', () => {
        called = true
        return 'local'
      })
    ).toEqual({ worktreeId: 'repo-1::/shared-branch', hostId: 'runtime:env-alpha' })
    expect(called).toBe(false)
  })

  it('resolves hostId from the active worktree record when executionHostId is null so twin hosts do not both match', () => {
    const localWorker = worktree('repo-1::/shared-branch', { hostId: 'local' })
    const remoteWorker = worktree('repo-1::/shared-branch', { hostId: 'runtime:env-alpha' })
    const empty = new Map<string, readonly ReturnType<typeof worktree>[]>()

    const active = resolveActiveSidebarWorkspace('repo-1::/shared-branch', null, (id) =>
      id === 'repo-1::/shared-branch' ? 'local' : undefined
    )

    expect(active).toEqual({ worktreeId: 'repo-1::/shared-branch', hostId: 'local' })
    expect(findActiveBotWorkerLine([localWorker], empty, active)).toBe(localWorker)
    expect(findActiveBotWorkerLine([remoteWorker], empty, active)).toBeUndefined()
  })

  it('falls back to null hostId only when the worktree record lookup fails', () => {
    const remoteWorker = worktree('repo-1::/shared-branch', { hostId: 'runtime:env-alpha' })
    const empty = new Map<string, readonly ReturnType<typeof worktree>[]>()

    const active = resolveActiveSidebarWorkspace('repo-1::/shared-branch', null, () => undefined)

    expect(active).toEqual({ worktreeId: 'repo-1::/shared-branch', hostId: null })
    expect(findActiveBotWorkerLine([remoteWorker], empty, active)).toBe(remoteWorker)
  })
})
