import { expect, it } from 'vitest'
import { reuseOrRecomputeGitStatusLineStats } from './git-status-line-stats-cache'
import { beginGitStatusLineStatsCacheWrite } from './git-status-line-stats-write-token'
import type { GitStatusEntry } from './git-status-types'

it('refreshes line counts when a safety poll sees a restage before watcher invalidation', async () => {
  const cacheKey = 'restaged'
  async function poll(indexOid: string, added: number) {
    const entry: GitStatusEntry = { path: 'file.txt', area: 'staged', status: 'modified', indexOid }
    await reuseOrRecomputeGitStatusLineStats({
      cacheKey,
      head: 'abc1234',
      entries: [entry],
      writeToken: beginGitStatusLineStatsCacheWrite(cacheKey),
      reuse: true,
      isAborted: () => false,
      recompute: async () => {
        entry.added = added
        return true
      }
    })
    return entry.added
  }

  expect(await poll('a999a0c', 1)).toBe(1)
  expect(await poll('efb833d', 3)).toBe(3)
})
