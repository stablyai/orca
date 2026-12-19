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

it('breaks running-count ties round-robin when more partitions than workers wait', async () => {
  const started: string[] = []
  const gates = new Map<string, PromiseWithResolvers<void>>()
  const items = ['h1-1', 'h1-2', 'h2-1', 'h2-2', 'h3-1', 'h3-2', 'h4-1', 'h4-2', 'h5-1', 'h5-2']
  const done = forEachFairlyWithConcurrency(
    items,
    4,
    (item) => item.split('-')[0],
    (item) => {
      started.push(item)
      if (item === 'h1-1') {
        return Promise.resolve()
      }
      const gate = Promise.withResolvers<void>()
      gates.set(item, gate)
      return gate.promise
    }
  )

  await Promise.resolve()
  await Promise.resolve()
  // h1-1 settled, tying h1 and h5 at 0 running; h5 must start before h1 gets a second item.
  expect(started).toEqual(['h1-1', 'h2-1', 'h3-1', 'h4-1', 'h5-1'])

  const h5First = gates.get('h5-1')
  gates.delete('h5-1')
  h5First?.resolve()
  await Promise.resolve()
  await Promise.resolve()
  // Now h5 and h1 tie at 0 running again; rotation serves h1 before h5 gets a second item.
  expect(started).toEqual(['h1-1', 'h2-1', 'h3-1', 'h4-1', 'h5-1', 'h1-2'])

  while (gates.size > 0) {
    const batch = [...gates.values()]
    gates.clear()
    for (const gate of batch) {
      gate.resolve()
    }
    await Promise.resolve()
    await Promise.resolve()
  }
  await done
  expect(started).toHaveLength(items.length)
})
