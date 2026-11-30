import { expect, it } from 'vitest'
import { PLUGIN_GIT_API } from './plugin-host-api-git'
import { PLUGIN_HOST_API_MINOR } from './plugin-host-api'
import { PLUGIN_HOST_API_MINOR_SINCE } from './plugin-host-api-releases'
import { PLUGIN_HOST_API_1_14_SINCE } from './plugin-host-api-1-14'

// Contract round-trips: the host parses every plugin answer through these schemas, so a bound
// below a value the host really produces turns a working read into a `malformed` failure.

it('accepts every file-status word the host produces, untracked included', () => {
  const words = ['modified', 'added', 'deleted', 'renamed', 'untracked', 'copied']
  const parsed = PLUGIN_GIT_API['git.status'].result.safeParse({
    entries: words.map((status) => ({
      path: 'a.txt',
      status,
      area: 'untracked',
      oldPath: null,
      added: null,
      removed: null
    })),
    head: null,
    branch: 'main',
    upstream: null
  })

  expect(parsed.success).toBe(true)
})

it('takes the statistics parameter on git.history and advertises it as host API 12', () => {
  const spec = PLUGIN_GIT_API['git.history']
  const parsed = spec.params.safeParse({
    workspaceId: 'ws-1',
    repo: '',
    limit: 50,
    includeStatistics: true
  })

  expect(parsed.success).toBe(true)
  expect(spec.paramsSince).toEqual({ includeStatistics: 12 })
  expect(PLUGIN_HOST_API_MINOR).toBeGreaterThanOrEqual(12)
  expect(
    spec.result.safeParse({
      commits: [
        {
          sha: 'a'.repeat(40),
          parents: [],
          author: null,
          timestamp: null,
          subject: 's',
          refs: [],
          statistics: { files: 1, insertions: 2, deletions: 3 }
        },
        {
          sha: 'b'.repeat(40),
          parents: [],
          author: null,
          timestamp: null,
          subject: 's',
          refs: [],
          statistics: null
        }
      ],
      hasMore: false
    }).success
  ).toBe(true)
})

it('takes the refs to walk on git.history as the RPC contract takes them', () => {
  const params = PLUGIN_GIT_API['git.history'].params

  expect(params.safeParse({ workspaceId: 'ws-1', repo: '', limit: 50 }).success).toBe(true)
  expect(
    params.safeParse({
      workspaceId: 'ws-1',
      repo: 'pkg/sub',
      limit: 50,
      skip: 10,
      includeStatistics: true
    }).success
  ).toBe(true)
  expect(params.safeParse({ workspaceId: 'ws-1', repo: '', limit: 50, refs: 'head' }).success).toBe(
    true
  )
  expect(params.safeParse({ workspaceId: 'ws-1', repo: '', limit: 50, refs: 'all' }).success).toBe(
    true
  )
  expect(
    params.safeParse({ workspaceId: 'ws-1', repo: '', limit: 50, refs: ['refs/heads/feat/x'] })
      .success
  ).toBe(true)
  expect(
    params.safeParse({
      workspaceId: 'ws-1',
      repo: '',
      limit: 50,
      refs: ['refs/heads/feat/x', 'refs/tags/v1.0.0', 'refs/remotes/origin/main']
    }).success
  ).toBe(true)
  expect(
    params.safeParse({ workspaceId: 'ws-1', repo: '', limit: 50, refs: ['feat'] }).success
  ).toBe(false)
})

it('TC-007-1 advertises git.remotes as a worker-only workspace read since host API 14', () => {
  const spec = PLUGIN_GIT_API['git.remotes']

  expect(spec.since).toBe(14)
  expect(spec.scope).toBe('any-workspace')
  expect(spec.capability).toBe('workspace:read')
  expect(spec.mutation).toBe(false)
  expect(spec.surfaces).toEqual(['worker'])
  expect(PLUGIN_HOST_API_MINOR).toBe(14)
  expect(PLUGIN_HOST_API_MINOR_SINCE[14]).toBe(PLUGIN_HOST_API_1_14_SINCE)
  expect(PLUGIN_HOST_API_1_14_SINCE).toBe('1.4.285')
})

it('TC-007-1 takes a workspace and repository and bounds every remote name and URL', () => {
  const spec = PLUGIN_GIT_API['git.remotes']

  expect(spec.params.safeParse({ workspaceId: 'ws-1', repo: '' }).success).toBe(true)
  expect(spec.params.safeParse({ workspaceId: 'ws-1', repo: 'pkg/sub' }).success).toBe(true)
  expect(spec.params.safeParse({ workspaceId: '', repo: '' }).success).toBe(false)
  expect(spec.params.safeParse({ workspaceId: 'ws-1', repo: 'a'.repeat(4097) }).success).toBe(false)

  expect(
    spec.result.safeParse({ remotes: [{ name: 'origin', url: 'git@github.com:org/repo.git' }] })
      .success
  ).toBe(true)
  expect(spec.result.safeParse({ remotes: [{ name: 'n'.repeat(257), url: 'u' }] }).success).toBe(
    false
  )
  expect(
    spec.result.safeParse({ remotes: [{ name: 'origin', url: 'u'.repeat(4097) }] }).success
  ).toBe(false)
})
