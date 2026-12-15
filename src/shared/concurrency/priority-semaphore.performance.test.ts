import { expect, it, vi } from 'vitest'
import { PrioritySemaphore } from './priority-semaphore'

it('drains equal priority FIFO with one bucket visit per waiter at 100 and 1000 requests', async () => {
  for (const count of [100, 1000]) {
    const semaphore = new PrioritySemaphore(1)
    const release = await semaphore.acquire(0)
    const buckets: unknown = Object.getOwnPropertyDescriptor(semaphore, 'buckets')?.value
    if (!(buckets instanceof Map)) {
      throw new Error('Missing semaphore buckets')
    }
    const iterate = buckets[Symbol.iterator].bind(buckets)
    let visits = 0
    const observe = vi.spyOn(buckets, Symbol.iterator).mockImplementation(function* () {
      for (const entry of iterate()) {
        visits++
        yield entry
      }
      return undefined
    })
    const admitted: number[] = []
    const queued = Array.from({ length: count }, (_, index) =>
      semaphore.acquire(0).then((done) => {
        admitted.push(index)
        done()
      })
    )
    release()
    await Promise.all(queued)
    expect(admitted).toEqual(Array.from({ length: count }, (_, index) => index))
    expect(visits).toBe(count)
    expect(semaphore.pendingCount).toBe(0)
    observe.mockRestore()
  }
})
