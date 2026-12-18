import { expect, it } from 'vitest'
import {
  forEachFairlyWithConcurrency,
  forEachWithConcurrency,
  mapWithConcurrency,
  mapWithConcurrencyUntilFailure,
  settleAllOrThrowFirst
} from './map-with-concurrency'

it('returns rejected promises for synchronous worker failures in small batches', async () => {
  const fail = (): Promise<never> => {
    throw new Error('Worker failed before returning a promise')
  }
  await expect(mapWithConcurrency([1], 2, fail)).rejects.toThrow(
    'Worker failed before returning a promise'
  )
  await expect(forEachWithConcurrency([1], 2, fail)).rejects.toThrow(
    'Worker failed before returning a promise'
  )
})

it('stops admitting items after a failure and settles in-flight ones before rejecting', async () => {
  const started: number[] = []
  let releaseSecond: () => void = () => {}
  let secondSettled = false
  const rejection = mapWithConcurrencyUntilFailure([0, 1, 2, 3], 2, async (item) => {
    started.push(item)
    if (item === 0) {
      throw new Error('first item failed')
    }
    await new Promise<void>((resolve) => {
      releaseSecond = resolve
    })
    secondSettled = true
  })
  let rejected = false
  rejection.catch(() => {
    rejected = true
  })
  await Promise.resolve()
  await Promise.resolve()
  expect(rejected).toBe(false)
  releaseSecond()
  await expect(rejection).rejects.toThrow('first item failed')
  expect(secondSettled).toBe(true)
  expect(started).toEqual([0, 1])
})

it('waits for every started promise and rejects with the earliest failure', async () => {
  const late = Promise.withResolvers<string>()
  let lateSettled = false
  const settled = settleAllOrThrowFirst([
    late.promise.finally(() => {
      lateSettled = true
    }),
    Promise.reject(new Error('earliest failure'))
  ])
  let rejected = false
  settled.catch(() => {
    rejected = true
  })
  await new Promise((resolve) => setImmediate(resolve))
  expect(rejected).toBe(false)
  late.reject(new Error('later failure'))
  await expect(settled).rejects.toThrow('earliest failure')
  expect(lateSettled).toBe(true)
  await expect(settleAllOrThrowFirst([Promise.resolve(1), Promise.resolve(2)])).resolves.toEqual([
    1, 2
  ])
})

it('a partition that never settles, listed first, cannot starve another partition', async () => {
  const started: string[] = []
  const items = ['hung-a', 'hung-b', 'hung-c', 'hung-d', 'hung-e', 'ok-a', 'ok-b']
  const done = forEachFairlyWithConcurrency(
    items,
    4,
    (item) => item.split('-')[0],
    (item) => {
      started.push(item)
      return item.startsWith('hung') ? new Promise(() => {}) : Promise.resolve()
    }
  )
  await new Promise((resolve) => setTimeout(resolve, 0))
  // Healthy items all ran; the hung partition got the rest of the workers, not every one.
  expect(started).toEqual(['hung-a', 'ok-a', 'hung-b', 'ok-b', 'hung-c', 'hung-d'])
  void done
})
