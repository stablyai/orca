import { afterEach, describe, expect, it, vi } from 'vitest'
import { SerialRerun } from './serial-rerun'

describe('SerialRerun', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('still runs the rerun asked for while a failing run was out, then is idle', async () => {
    vi.useFakeTimers()
    const firstRead = Promise.withResolvers<void>()
    let runs = 0
    const rerun = new SerialRerun(async (listed) => {
      runs += 1
      if (runs === 1) {
        await firstRead.promise
      }
      listed()
    })

    const first = rerun.start()
    const queued = rerun.start()
    firstRead.reject(new Error('read failed'))

    await expect(first).resolves.toBeUndefined()
    await expect(queued).resolves.toBeUndefined()
    expect(runs).toBe(2)
    expect(rerun.current()).toBeNull()

    let listed = false
    void rerun.nextListed().then(() => {
      listed = true
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(listed).toBe(true)
  })

  it('rejects a lone failing run and is idle after it', async () => {
    const rerun = new SerialRerun(async () => {
      throw new Error('read failed')
    })

    await expect(rerun.start()).rejects.toThrow('read failed')
    expect(rerun.current()).toBeNull()
  })

  it('can start again after a callback throws before returning its promise', async () => {
    let fail = true
    const rerun = new SerialRerun(() => {
      if (fail) {
        throw new Error('read could not start')
      }
      return Promise.resolve()
    })

    await expect(rerun.start()).rejects.toThrow('read could not start')
    fail = false
    await expect(rerun.start()).resolves.toBeUndefined()
    expect(rerun.current()).toBeNull()
  })

  it('queues a start requested by the callback instead of starting an overlapping run', async () => {
    const firstRead = Promise.withResolvers<void>()
    const states: string[] = []
    let queued: Promise<void> | undefined
    const rerun = new SerialRerun(async () => {
      if (states.length === 0) {
        states.push('first started')
        queued = rerun.start()
        await firstRead.promise
        states.push('first finished')
      } else {
        states.push('second started')
      }
    })

    const first = rerun.start()
    expect(states).toEqual(['first started'])
    firstRead.resolve()
    await Promise.all([first, queued])
    expect(states).toEqual(['first started', 'first finished', 'second started'])
    expect(rerun.current()).toBeNull()
  })

  it("settles every caller with the rerun's error when the rerun fails too", async () => {
    const firstRead = Promise.withResolvers<void>()
    let runs = 0
    const rerun = new SerialRerun(async () => {
      runs += 1
      if (runs === 1) {
        await firstRead.promise
      }
      throw new Error(`read ${runs} failed`)
    })

    const first = rerun.start()
    const queued = rerun.start()
    firstRead.resolve()

    await expect(first).rejects.toThrow('read 2 failed')
    await expect(queued).rejects.toThrow('read 2 failed')
    expect(runs).toBe(2)
    expect(rerun.current()).toBeNull()
  })
})
