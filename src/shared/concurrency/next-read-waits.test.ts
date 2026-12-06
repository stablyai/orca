import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextReadWaits } from './next-read-waits'

describe('NextReadWaits', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('detaches timed-out waiters from later and current queues so stalled reads do not leak', async () => {
    vi.useFakeTimers()
    const waits = new NextReadWaits(100)

    const beforeRead = waits.next(false)
    expect(waits.waiterCount).toBe(1)
    await vi.advanceTimersByTimeAsync(100)
    await beforeRead
    expect(waits.waiterCount).toBe(0)

    const listed = waits.reading()
    expect(waits.listing()).toBe(true)

    for (let i = 0; i < 5; i += 1) {
      const pending = waits.next(false)
      expect(waits.waiterCount).toBe(1)
      await vi.advanceTimersByTimeAsync(100)
      await pending
      expect(waits.waiterCount).toBe(0)
    }

    expect(waits.listing()).toBe(true)
    listed()
    expect(waits.listing()).toBe(false)
  })

  it('detaches a waiter queued in later after reading() promotes it to current and it times out', async () => {
    vi.useFakeTimers()
    const waits = new NextReadWaits(50)

    const queued = waits.next(true)
    expect(waits.waiterCount).toBe(1)

    const listed = waits.reading()
    expect(waits.listing()).toBe(true)
    expect(waits.waiterCount).toBe(1)

    await vi.advanceTimersByTimeAsync(50)
    await queued
    expect(waits.waiterCount).toBe(0)

    listed()
    expect(waits.listing()).toBe(false)
  })

  it('resolves current waiters on listed() without disturbing later waiters, and drains all on idle()', async () => {
    vi.useFakeTimers()
    const waits = new NextReadWaits(1000)
    const listed = waits.reading()

    let currentResolved = false
    let laterResolved = false
    const currentWait = waits.next(false).then(() => {
      currentResolved = true
    })
    const laterWait = waits.next(true).then(() => {
      laterResolved = true
    })
    expect(waits.waiterCount).toBe(2)

    listed()
    await currentWait
    expect(currentResolved).toBe(true)
    expect(laterResolved).toBe(false)
    expect(waits.listing()).toBe(false)
    expect(waits.waiterCount).toBe(1)

    // Calling listed() again is a no-op and must not settle later waiters.
    listed()
    await Promise.resolve()
    expect(laterResolved).toBe(false)
    expect(waits.waiterCount).toBe(1)

    waits.idle()
    await laterWait
    expect(laterResolved).toBe(true)
    expect(waits.waiterCount).toBe(0)
  })
})
