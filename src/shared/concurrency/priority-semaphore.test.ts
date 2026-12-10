import { expect, it } from 'vitest'
import { PrioritySemaphore } from './priority-semaphore'

it('preserves dynamic promotion, FIFO ties, cancellation and single-release permits', async () => {
  const semaphore = new PrioritySemaphore(1)
  const release = await semaphore.acquire(0)
  const canceled = new AbortController()
  const order: string[] = []
  let rank = 10
  const take = (name: string, priority: number | (() => number), signal?: AbortSignal) =>
    semaphore.acquire(priority, signal).then((done) => {
      order.push(name)
      done()
      done()
    })
  const first = take('fixed-first', 0)
  const dynamic = take('promoted', () => rank)
  const last = take('fixed-last', 0)
  const ignored = take('canceled', -1, canceled.signal).catch(() => undefined)
  canceled.abort()
  rank = 0
  release()
  await Promise.all([first, dynamic, last, ignored])
  expect(order).toEqual(['fixed-first', 'promoted', 'fixed-last'])
  expect(semaphore.pendingCount).toBe(0)
})

it('takes free permits synchronously without queueing', () => {
  const semaphore = new PrioritySemaphore(1)
  const release = semaphore.tryAcquire()
  expect(release).not.toBeNull()
  expect(semaphore.tryAcquire()).toBeNull()
  expect(semaphore.pendingCount).toBe(0)
  release?.()
  expect(semaphore.tryAcquire()).not.toBeNull()
})
