import { expect, it } from 'vitest'
import { PLUGIN_GIT_WRITE_API } from './plugin-host-api-git-write'
import { PLUGIN_GIT_REPO_PATH_MAX_LENGTH } from './plugin-host-api-git'
import { PLUGIN_HOST_API, PLUGIN_HOST_API_MINOR } from './plugin-host-api'
import { PLUGIN_HOST_API_MINOR_SINCE } from './plugin-host-api-releases'
import { PLUGIN_HOST_API_1_15_SINCE } from './plugin-host-api-1-15'
import { PLUGIN_HOST_API_1_16_SINCE } from './plugin-host-api-1-16'
import { PLUGIN_HOST_API_1_17_SINCE } from './plugin-host-api-1-17'

// Contract round-trips for the Git writes a worker may run on a workspace (plans
// DP-20261201-11 §6.3 and DP-20261208-01 §6.3): each is a worker-only mutation gated by
// `workspace:write`, and a new branch starts at a full commit id, because the runtime refuses
// anything shorter. The file writes take a repository plus a bounded set of paths inside it.

const writeNames = ['git.fetch', 'git.pull', 'git.createBranch', 'git.switchBranch'] as const

it('TC-007-1 advertises every write as a worker-only workspace mutation since host API 15', () => {
  for (const name of writeNames) {
    const spec = PLUGIN_GIT_WRITE_API[name]

    expect(spec.since).toBe(15)
    expect(spec.scope).toBe('any-workspace')
    expect(spec.capability).toBe('workspace:write')
    expect(spec.mutation).toBe(true)
    expect(spec.surfaces).toEqual(['worker'])
    // The method table spreads this module, so the gate reads the same spec plugins are offered.
    expect(PLUGIN_HOST_API[name]).toBe(spec)
  }
  expect(PLUGIN_HOST_API_MINOR).toBeGreaterThanOrEqual(15)
  expect(PLUGIN_HOST_API_MINOR_SINCE[15]).toBe(PLUGIN_HOST_API_1_15_SINCE)
  expect(PLUGIN_HOST_API_1_15_SINCE).toBe('1.4.286')
})

it('TC-007-2 takes a workspace for each write and a full commit id for a new branch', () => {
  expect(PLUGIN_GIT_WRITE_API['git.fetch'].params.safeParse({ workspaceId: 'ws-1' }).success).toBe(
    true
  )
  expect(PLUGIN_GIT_WRITE_API['git.pull'].params.safeParse({ workspaceId: 'ws-1' }).success).toBe(
    true
  )
  expect(
    PLUGIN_GIT_WRITE_API['git.switchBranch'].params.safeParse({
      workspaceId: 'ws-1',
      name: 'feature/x'
    }).success
  ).toBe(true)

  const create = PLUGIN_GIT_WRITE_API['git.createBranch'].params
  expect(
    create.safeParse({ workspaceId: 'ws-1', name: 'feature/x', startPoint: 'a'.repeat(40) }).success
  ).toBe(true)
  expect(
    create.safeParse({ workspaceId: 'ws-1', name: 'feature/x', startPoint: 'A'.repeat(64) }).success
  ).toBe(true)
  // A short or non-hex start point would name no single commit; the runtime refuses it anyway.
  expect(
    create.safeParse({ workspaceId: 'ws-1', name: 'feature/x', startPoint: 'a'.repeat(39) }).success
  ).toBe(false)
  expect(
    create.safeParse({ workspaceId: 'ws-1', name: 'feature/x', startPoint: 'a'.repeat(41) }).success
  ).toBe(false)
  expect(
    create.safeParse({ workspaceId: 'ws-1', name: 'feature/x', startPoint: 'z'.repeat(40) }).success
  ).toBe(false)
  expect(
    create.safeParse({ workspaceId: 'ws-1', name: '', startPoint: 'a'.repeat(40) }).success
  ).toBe(false)
})

it('TC-007-3 refuses a call without a workspace and any field the method does not take', () => {
  for (const name of writeNames) {
    const params = PLUGIN_GIT_WRITE_API[name].params

    expect(params.safeParse({}).success).toBe(false)
    expect(params.safeParse({ workspaceId: '' }).success).toBe(false)
    // `repoKey` belongs to the worker request; these methods address the root repository only.
    expect(params.safeParse({ workspaceId: 'ws-1', repoKey: '' }).success).toBe(false)
  }
})

it('TC-007-1 answers every write with ok, and a branch where the operation names one', () => {
  expect(PLUGIN_GIT_WRITE_API['git.fetch'].result.safeParse({ ok: true }).success).toBe(true)
  expect(PLUGIN_GIT_WRITE_API['git.pull'].result.safeParse({ ok: true }).success).toBe(true)
  expect(PLUGIN_GIT_WRITE_API['git.fetch'].result.safeParse({ ok: false }).success).toBe(false)

  for (const name of ['git.createBranch', 'git.switchBranch'] as const) {
    expect(
      PLUGIN_GIT_WRITE_API[name].result.safeParse({ ok: true, branch: 'feature/x' }).success
    ).toBe(true)
    expect(PLUGIN_GIT_WRITE_API[name].result.safeParse({ ok: true }).success).toBe(false)
  }
})

const fileWriteNames = ['git.stage', 'git.unstage', 'git.discard'] as const

it('TC-007-1 advertises every file write as a worker-only workspace mutation since host API 16', () => {
  for (const name of fileWriteNames) {
    const spec = PLUGIN_GIT_WRITE_API[name]

    expect(spec.since).toBe(16)
    expect(spec.scope).toBe('any-workspace')
    expect(spec.capability).toBe('workspace:write')
    expect(spec.mutation).toBe(true)
    expect(spec.surfaces).toEqual(['worker'])
    expect(PLUGIN_HOST_API[name]).toBe(spec)
  }
  expect(PLUGIN_HOST_API_MINOR).toBe(17)
  expect(PLUGIN_HOST_API_MINOR_SINCE[16]).toBe(PLUGIN_HOST_API_1_16_SINCE)
  expect(PLUGIN_HOST_API_MINOR_SINCE[17]).toBe(PLUGIN_HOST_API_1_17_SINCE)
  expect(PLUGIN_HOST_API_1_16_SINCE).toBe('1.4.387')
  expect(PLUGIN_HOST_API_1_17_SINCE).toBe('1.4.387')
})

it('TC-007-2 takes a workspace, a repository and 1..2000 paths inside it', () => {
  for (const name of fileWriteNames) {
    const params = PLUGIN_GIT_WRITE_API[name].params
    const longestPath = 'a'.repeat(PLUGIN_GIT_REPO_PATH_MAX_LENGTH)
    const onePath = ['src/a.ts']

    // `repo` names the workspace root when empty, as the read methods report it.
    expect(params.safeParse({ workspaceId: 'ws-1', repo: '', paths: onePath }).success).toBe(true)
    expect(params.safeParse({ workspaceId: 'ws-1', repo: 'pkg/sub', paths: onePath }).success).toBe(
      true
    )
    expect(
      params.safeParse({ workspaceId: 'ws-1', repo: 'pkg/sub', paths: Array(2000).fill('a.ts') })
        .success
    ).toBe(true)
    expect(params.safeParse({ workspaceId: 'ws-1', repo: '', paths: [longestPath] }).success).toBe(
      true
    )
    // The repository and the paths are both required, and nothing else is accepted.
    expect(params.safeParse({ workspaceId: 'ws-1', paths: onePath }).success).toBe(false)
    expect(params.safeParse({ workspaceId: 'ws-1', repo: '' }).success).toBe(false)
    expect(
      params.safeParse({ workspaceId: 'ws-1', repo: '', paths: onePath, scope: 'all' }).success
    ).toBe(false)
  }
})

it('TC-007-3 refuses an empty list, more than 2000 paths, and an empty or overlong path', () => {
  for (const name of fileWriteNames) {
    const params = PLUGIN_GIT_WRITE_API[name].params
    const parse = (paths: unknown) => params.safeParse({ workspaceId: 'ws-1', repo: '', paths })

    expect(parse([]).success).toBe(false)
    expect(parse(Array(2001).fill('a.ts')).success).toBe(false)
    expect(parse(['']).success).toBe(false)
    expect(parse(['a'.repeat(PLUGIN_GIT_REPO_PATH_MAX_LENGTH + 1)]).success).toBe(false)
    expect(parse(['a.ts', 1]).success).toBe(false)
  }
})

it('TC-007-1 answers every file write with ok', () => {
  for (const name of fileWriteNames) {
    expect(PLUGIN_GIT_WRITE_API[name].result.safeParse({ ok: true }).success).toBe(true)
    expect(PLUGIN_GIT_WRITE_API[name].result.safeParse({ ok: false }).success).toBe(false)
  }
})

it('TC-019-1 advertises git.commit as a worker-only workspace mutation since host API 17', () => {
  const spec = PLUGIN_GIT_WRITE_API['git.commit']

  expect(spec.since).toBe(17)
  expect(spec.scope).toBe('any-workspace')
  expect(spec.capability).toBe('workspace:write')
  expect(spec.mutation).toBe(true)
  expect(spec.surfaces).toEqual(['worker'])
  // The method table spreads this module, so the gate reads the same spec plugins are offered.
  expect(PLUGIN_HOST_API['git.commit']).toBe(spec)
})

it('TC-019-2 takes a workspace, a repository and a 1..4096 character trimmed message', () => {
  const params = PLUGIN_GIT_WRITE_API['git.commit'].params

  expect(params.safeParse({ workspaceId: 'ws-1', repo: '', message: 'fix: x' }).success).toBe(true)
  expect(
    params.safeParse({ workspaceId: 'ws-1', repo: 'pkg/sub', message: 'a'.repeat(4096) }).success
  ).toBe(true)
  expect(params.safeParse({ workspaceId: 'ws-1', repo: '', message: '   ' }).success).toBe(false)
  expect(
    params.safeParse({ workspaceId: 'ws-1', repo: '', message: 'a'.repeat(4097) }).success
  ).toBe(false)
  // The repository is required (`''` names the workspace root); nothing else is accepted.
  expect(params.safeParse({ workspaceId: 'ws-1', message: 'fix: x' }).success).toBe(false)
  expect(params.safeParse({ workspaceId: '', repo: '', message: 'fix: x' }).success).toBe(false)
  expect(
    params.safeParse({ workspaceId: 'ws-1', repo: '', message: 'fix: x', repoKey: '' }).success
  ).toBe(false)
})

it('TC-019-1 answers git.commit with ok and the new HEAD, which a host without one reports null', () => {
  const result = PLUGIN_GIT_WRITE_API['git.commit'].result

  expect(result.safeParse({ ok: true, sha: 'a'.repeat(40) }).success).toBe(true)
  expect(result.safeParse({ ok: true, sha: null }).success).toBe(true)
  expect(result.safeParse({ ok: true, sha: 'a'.repeat(129) }).success).toBe(false)
  expect(result.safeParse({ ok: true }).success).toBe(false)
  expect(result.safeParse({ ok: false, sha: null }).success).toBe(false)
})
