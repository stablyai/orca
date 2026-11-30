import { expect, it } from 'vitest'
import { PLUGIN_GIT_API } from './plugin-host-api-git'
import { PLUGIN_HOST_API_MINOR } from './plugin-host-api'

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
