import { expect, it } from 'vitest'
import {
  applyGitHubCachePatch,
  diffGitHubCache,
  gitHubCacheConflicts,
  type GitHubCache
} from './github-cache-patch'

function issue(title: string, fetchedAt: number): GitHubCache['issue'][string] {
  return {
    data: { number: 1, title, state: 'open', url: 'https://example.org/1', labels: [] },
    fetchedAt
  }
}

function save(current: GitHubCache, before: GitHubCache, after: GitHubCache): GitHubCache {
  const patch = diffGitHubCache(before, after)
  if (!patch) {
    throw new Error('Expected a cache change')
  }
  return applyGitHubCachePatch(current, patch)
}

it('keeps another window閳ユ獨 refresh, insertion and invalidation across a stale save', () => {
  const base = { issue: { a: issue('old', 1) }, pr: { gone: { data: null, fetchedAt: 1 } } }
  const first = save(base, base, {
    issue: { a: issue('fresh', 3), b: { data: null, fetchedAt: 3 } },
    pr: { topic: { data: null, fetchedAt: 3 } }
  })
  const second = save(first, base, {
    issue: { ...base.issue, c: { data: null, fetchedAt: 4 } },
    pr: base.pr
  })
  expect(second.issue.a.data?.title).toBe('fresh')
  expect(Object.keys(second.issue).sort()).toEqual(['a', 'b', 'c'])
  expect(Object.keys(second.pr)).toEqual(['topic'])
})

it('applies edits and invalidation only to the version the window observed', () => {
  const base = { issue: { a: issue('old', 2) }, pr: {} }
  const edited = save(base, base, { issue: { a: issue('edited', 2) }, pr: {} })
  expect(edited.issue.a.data?.title).toBe('edited')
  const removed = { issue: {}, pr: {} }
  expect(save(edited, base, removed).issue.a.data?.title).toBe('edited')
  const invalidated = save(edited, edited, { issue: { a: issue('edited', 0) }, pr: {} })
  expect(invalidated.issue.a.fetchedAt).toBe(0)
  expect(save(invalidated, base, edited).issue.a.fetchedAt).toBe(0)
  expect(save(removed, base, edited).issue).toEqual({})
})

it('keeps the newest refresh when responses arrive out of order and bounds the merged cache', () => {
  const base = { issue: { a: issue('initial', 1) }, pr: {} }
  const fresh = save(base, base, { issue: { a: issue('newest', 800) }, pr: {} })
  const late = save(fresh, base, { issue: { a: issue('older', 700) }, pr: {} })
  expect(late.issue.a.data?.title).toBe('newest')
  const batch = Object.fromEntries(
    Array.from({ length: 500 }, (_, i) => [String(i), issue('other', i + 1)])
  )
  const merged = save(late, { issue: {}, pr: {} }, { issue: batch, pr: {} })
  expect(Object.keys(merged.issue).length).toBe(500)
  expect(merged.issue.a.data?.title).toBe('newest')
  expect(merged.issue['0']).toBeUndefined()
})

it('rejects a delayed refresh after invalidation or removal until the writer observes it', () => {
  const base = { issue: { a: issue('old', 10) }, pr: { b: { data: null, fetchedAt: 10 } } }
  const delayed = { issue: { a: issue('late', 20) }, pr: { b: { data: null, fetchedAt: 20 } } }
  const cleared = save(base, base, { issue: { a: issue('old', 0) }, pr: {} })
  const patch = diffGitHubCache(base, delayed)!
  const merged = applyGitHubCachePatch(cleared, patch)
  expect(merged.issue.a.fetchedAt).toBe(0)
  expect(merged.pr.b).toBeUndefined()
  expect(gitHubCacheConflicts(merged, patch)).toEqual({
    issue: { a: issue('old', 0) },
    pr: { b: null }
  })
  const refreshed = save(cleared, cleared, {
    issue: { a: issue('new', 30) },
    pr: { b: { data: null, fetchedAt: 30 } }
  })
  expect(refreshed.issue.a.data?.title).toBe('new')
  expect(refreshed.pr.b.fetchedAt).toBe(30)
})
