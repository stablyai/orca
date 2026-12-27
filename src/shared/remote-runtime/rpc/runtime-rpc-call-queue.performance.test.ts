// Perf contract: opening a remote bot item (`bots.items.owner.show`) must start immediately in its
// own 2-slot interactive lane without waiting behind unrelated foreground calls or starving
// terminal-attach RPCs.
import { describe, expect, it, vi } from 'vitest'
import { RuntimeRpcCallQueueOverloadError, RuntimeRpcCallQueuePool } from './runtime-rpc-call-queue'

function deferred(): PromiseWithResolvers<void> {
  return Promise.withResolvers<void>()
}

describe('RuntimeRpcCallQueuePool bot-item-show lane', () => {
  it.each([8, 80])(
    'starts bots.items.owner.show immediately behind %i held foreground calls and saturated terminal-attach calls',
    async (foregroundCount) => {
      const pool = new RuntimeRpcCallQueuePool()
      const foregroundGates = Array.from({ length: foregroundCount }, deferred)
      const backgroundGates = Array.from({ length: 2 }, deferred)
      const attachGates = Array.from({ length: 8 }, deferred)

      const foregroundCalls = foregroundGates.map((gate, index) =>
        pool.enqueue(
          'env-1',
          index % 2 === 0 ? 'agentSession.send' : 'bots.items.owner.list',
          () => gate.promise
        )
      )
      const backgroundCalls = backgroundGates.map((gate) =>
        pool.enqueue('env-1', 'git.status', () => gate.promise)
      )
      const attachCalls = attachGates.map((gate, index) =>
        pool.enqueue(
          'env-1',
          index % 2 === 0 ? 'agentSession.history' : 'terminal.resolvePane',
          () => gate.promise
        )
      )

      let listStarted = false
      const extraList = pool.enqueue('env-1', 'bots.items.owner.list', async () => {
        listStarted = true
      })

      let startedShows = 0
      const showCalls = [0, 1].map(() =>
        pool.enqueue('env-1', 'bots.items.owner.show', async () => {
          startedShows += 1
        })
      )

      const listStartedWhileHeld = listStarted
      const showsStartedWhileHeld = startedShows

      for (const gate of [...foregroundGates, ...backgroundGates, ...attachGates]) {
        gate.resolve()
      }
      await Promise.all([
        ...foregroundCalls,
        ...backgroundCalls,
        ...attachCalls,
        extraList,
        ...showCalls
      ])

      expect(listStartedWhileHeld).toBe(false)
      expect(showsStartedWhileHeld).toBe(2)
    }
  )

  it('keeps foreground and terminal-attach calls unblocked while bots.items.owner.show saturates its 2-slot lane', async () => {
    const pool = new RuntimeRpcCallQueuePool()
    // Enqueue 8 slow owner.show calls: 2 run in the dedicated lane and 6 wait behind them,
    // without taking any of the 8 default foreground slots or terminal-attach slots.
    const showGates = Array.from({ length: 8 }, deferred)
    let startedShows = 0
    const showCalls = showGates.map((gate) =>
      pool.enqueue('env-1', 'bots.items.owner.show', () => {
        startedShows += 1
        return gate.promise
      })
    )

    let foregroundStarted = false
    let attachStarted = false
    const foregroundCall = pool.enqueue('env-1', 'agentSession.send', async () => {
      foregroundStarted = true
    })
    const attachCall = pool.enqueue('env-1', 'agentSession.history', async () => {
      attachStarted = true
    })

    const observed = { startedShows, foregroundStarted, attachStarted }

    for (const gate of showGates) {
      gate.resolve()
    }
    await Promise.all([...showCalls, foregroundCall, attachCall])

    expect(observed).toEqual({
      startedShows: 2,
      foregroundStarted: true,
      attachStarted: true
    })
  })

  it('caps bots.items.owner.show at 2 active calls, drains FIFO, withdraws aborted waiters, and cleans up on drain', async () => {
    const pool = new RuntimeRpcCallQueuePool(8, 2, 2, 2, 100)
    const started: string[] = []
    const firstGate = deferred()
    const secondGate = deferred()
    const fourthGate = deferred()
    const fifthGate = deferred()

    const firstController = new AbortController()
    const firstAddSpy = vi.spyOn(firstController.signal, 'addEventListener')
    const firstRemoveSpy = vi.spyOn(firstController.signal, 'removeEventListener')
    const thirdController = new AbortController()

    const first = pool.enqueue(
      'env-1',
      'bots.items.owner.show',
      async () => {
        started.push('first')
        await firstGate.promise
      },
      25,
      firstController.signal
    )
    const second = pool.enqueue(
      'env-1',
      'bots.items.owner.show',
      async () => {
        started.push('second')
        await secondGate.promise
      },
      25
    )
    const third = pool.enqueue(
      'env-1',
      'bots.items.owner.show',
      async () => {
        started.push('third')
      },
      25,
      thirdController.signal
    )
    const fourth = pool.enqueue(
      'env-1',
      'bots.items.owner.show',
      async () => {
        started.push('fourth')
        await fourthGate.promise
      },
      25
    )

    expect(started).toEqual(['first', 'second'])
    expect(firstAddSpy).toHaveBeenCalledTimes(1)
    expect(firstRemoveSpy).toHaveBeenCalledTimes(1)

    await expect(
      pool.enqueue('env-1', 'bots.items.owner.show', async () => {
        started.push('overflow')
      })
    ).rejects.toBeInstanceOf(RuntimeRpcCallQueueOverloadError)

    const cancelReason = new Error('left item')
    thirdController.abort(cancelReason)
    await expect(third).rejects.toBe(cancelReason)

    const fifth = pool.enqueue(
      'env-1',
      'bots.items.owner.show',
      async () => {
        started.push('fifth')
        await fifthGate.promise
      },
      25
    )
    expect(started).toEqual(['first', 'second'])

    firstGate.resolve()
    await first
    expect(started).toEqual(['first', 'second', 'fourth'])

    secondGate.resolve()
    await second
    expect(started).toEqual(['first', 'second', 'fourth', 'fifth'])

    fourthGate.resolve()
    fifthGate.resolve()
    await Promise.all([fourth, fifth])

    // Full retained-byte budget and both slots are available again after the bucket drains.
    let resumedAfterDrain = 0
    const afterDrain = [0, 1].map(() =>
      pool.enqueue(
        'env-1',
        'bots.items.owner.show',
        async () => {
          resumedAfterDrain += 1
        },
        50
      )
    )
    expect(resumedAfterDrain).toBe(2)
    await Promise.all(afterDrain)
  })
})
