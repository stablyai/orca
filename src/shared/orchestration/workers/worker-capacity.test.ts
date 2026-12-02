import { expect, it } from 'vitest'
import { resolveWorkerCapacityLimits, withWorkerCapacityLimit } from './worker-capacity'

it('reads no limit from absent or malformed settings, never a zero', () => {
  expect(resolveWorkerCapacityLimits(undefined)).toBeNull()
  expect(resolveWorkerCapacityLimits({})).toBeNull()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a hand-edited settings file may hold anything.
  const broken = { maxLive: 'six', perRepo: { a: -1, b: 2.5 } } as never
  expect(resolveWorkerCapacityLimits(broken)).toBeNull()
  expect(resolveWorkerCapacityLimits({ maxLive: 0 })).toEqual({ maxLive: 0, perRepo: {} })
})

it('sets and removes the host limit and project limits independently', () => {
  const host = withWorkerCapacityLimit(undefined, { max: 6 })
  expect(host).toEqual({ maxLive: 6 })
  const both = withWorkerCapacityLimit(host, { repoId: 'repo-a', max: 3 })
  expect(both).toEqual({ maxLive: 6, perRepo: { 'repo-a': 3 } })
  expect(withWorkerCapacityLimit(both, { max: null })).toEqual({ perRepo: { 'repo-a': 3 } })
  expect(withWorkerCapacityLimit(both, { repoId: 'repo-a', max: null })).toEqual({ maxLive: 6 })
})
