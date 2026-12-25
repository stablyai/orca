import { expect, it } from 'vitest'
import {
  PLUGIN_GIT_API,
  PLUGIN_GIT_MAX_LIMIT,
  PLUGIN_GIT_SUBJECT_MAX_LENGTH
} from './plugin-host-api-git'
import { GIT_HISTORY_MAX_LIMIT } from '../../git/history/git-history-types'
import { PLUGIN_HOST_API_MINOR } from './plugin-host-api'
import { PLUGIN_HOST_API_MINOR_SINCE } from './plugin-host-api-releases'
import { PLUGIN_HOST_API_1_14_SINCE } from './plugin-host-api-1-14'
import { PLUGIN_HOST_API_1_17_SINCE } from './plugin-host-api-1-17'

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
  expect(PLUGIN_HOST_API_MINOR).toBe(17)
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

it('TC-011-1 git.refs reports a worktree flag and never the checkout path', () => {
  const spec = PLUGIN_GIT_API['git.refs']

  const ref = {
    id: 'refs/heads/main',
    name: 'main',
    revision: 'a'.repeat(40),
    category: 'branches'
  }
  expect(spec.result.safeParse({ refs: [{ ...ref, worktree: true }] }).success).toBe(true)
  expect(spec.result.safeParse({ refs: [{ ...ref, worktree: false }] }).success).toBe(true)
  // The old field carried the host path; a plugin must not be able to learn it.
  expect(
    spec.result.safeParse({ refs: [{ ...ref, worktreePath: '/Users/dev/app' }] }).success
  ).toBe(false)
  expect(spec.result.safeParse({ refs: [ref] }).success).toBe(false)
})

it('TC-011-2 git.diff requires the file path its binding reads', () => {
  const params = PLUGIN_GIT_API['git.diff'].params

  // The binding refuses a call without a path; the schema must say the same instead of advertising one.
  expect(
    params.safeParse({ workspaceId: 'ws-1', repo: '', target: 'WIP', path: 'a.ts' }).success
  ).toBe(true)
  expect(params.safeParse({ workspaceId: 'ws-1', repo: '', target: 'WIP' }).success).toBe(false)
})

it('requires full object IDs for commit files and commit diffs', () => {
  const scope = { workspaceId: 'ws-1', repo: '' }
  const files = PLUGIN_GIT_API['git.commitFiles'].params
  const diff = PLUGIN_GIT_API['git.diff'].params
  for (const sha of ['a'.repeat(40), 'b'.repeat(64)]) {
    expect(files.safeParse({ ...scope, sha }).success).toBe(true)
    expect(diff.safeParse({ ...scope, target: sha, path: 'a.ts' }).success).toBe(true)
  }
  for (const sha of ['HEAD', 'abcdef1', 'f'.repeat(41), 'z'.repeat(40)]) {
    expect(files.safeParse({ ...scope, sha }).success).toBe(false)
    expect(diff.safeParse({ ...scope, target: sha, path: 'a.ts' }).success).toBe(false)
  }
  expect(files.safeParse({ ...scope, sha: 'WIP' }).success).toBe(false)
})

it('TC-012-1 the public history limit is the runtime cap, not a second number', () => {
  expect(PLUGIN_GIT_MAX_LIMIT).toBe(GIT_HISTORY_MAX_LIMIT)

  const params = PLUGIN_GIT_API['git.history'].params
  expect(
    params.safeParse({ workspaceId: 'ws-1', repo: '', limit: GIT_HISTORY_MAX_LIMIT }).success
  ).toBe(true)
  expect(
    params.safeParse({ workspaceId: 'ws-1', repo: '', limit: GIT_HISTORY_MAX_LIMIT + 1 }).success
  ).toBe(false)
})

it('TC-013-1 an over-long subject is cut to the length the result accepts', () => {
  const spec = PLUGIN_GIT_API['git.history']
  const commit = {
    sha: 'a'.repeat(40),
    parents: [],
    author: null,
    timestamp: null,
    refs: [],
    statistics: null
  }

  expect(
    spec.result.safeParse({
      commits: [{ ...commit, subject: 's'.repeat(PLUGIN_GIT_SUBJECT_MAX_LENGTH) }],
      hasMore: false
    }).success
  ).toBe(true)
  expect(
    spec.result.safeParse({
      commits: [{ ...commit, subject: 's'.repeat(PLUGIN_GIT_SUBJECT_MAX_LENGTH + 1) }],
      hasMore: false
    }).success
  ).toBe(false)
})

it('TC-019-1 advertises git.generateCommitMessage as a worker-only workspace read since host API 17', () => {
  const spec = PLUGIN_GIT_API['git.generateCommitMessage']

  expect(spec.since).toBe(17)
  expect(spec.scope).toBe('any-workspace')
  expect(spec.capability).toBe('workspace:read')
  expect(spec.mutation).toBe(false)
  expect(spec.surfaces).toEqual(['worker'])
  expect(PLUGIN_HOST_API_MINOR_SINCE[17]).toBe(PLUGIN_HOST_API_1_17_SINCE)
  expect(PLUGIN_HOST_API_1_17_SINCE).toBe('1.4.387')
})

it('TC-019-2 takes a workspace and repository, and answers either the message or the reason', () => {
  const spec = PLUGIN_GIT_API['git.generateCommitMessage']

  expect(spec.params.safeParse({ workspaceId: 'ws-1', repo: '' }).success).toBe(true)
  expect(spec.params.safeParse({ workspaceId: 'ws-1', repo: 'pkg/sub' }).success).toBe(true)
  expect(spec.params.safeParse({ workspaceId: 'ws-1' }).success).toBe(false)
  expect(spec.params.safeParse({ workspaceId: 'ws-1', repo: '', message: 'x' }).success).toBe(false)

  expect(spec.result.safeParse({ success: true, message: 'fix: x' }).success).toBe(true)
  expect(
    spec.result.safeParse({ success: false, error: 'No staged changes to summarize.' }).success
  ).toBe(true)
  expect(
    spec.result.safeParse({ success: false, error: 'Generation canceled.', canceled: true }).success
  ).toBe(true)
  expect(spec.result.safeParse({ success: true }).success).toBe(false)
  expect(spec.result.safeParse({ success: false }).success).toBe(false)
})
