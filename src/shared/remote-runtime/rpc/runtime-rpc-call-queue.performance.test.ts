// Perf contract (PR #87534): opening a remote bot item (`bots.items.owner.show`) must start
// immediately in its own interactive lane (standard per-lane concurrency bound of 8) without
// waiting behind unrelated foreground calls, other in-flight item reads, or starving
// terminal-attach RPCs.
import { describe, expect, it, vi } from 'vitest'
import { RuntimeRpcCallQueueOverloadError, RuntimeRpcCallQueuePool } from './runtime-rpc-call-queue'

function deferred(): PromiseWithResolvers<void> {
  return Promise.withResolvers<void>()
}

// A click on a paired server waited behind eight unrelated requests even on a shared connection (PR #101254).
describe('ordinary paired requests', () => {
  function heldRequests() {
    const pool = new RuntimeRpcCallQueuePool()
    const gate = deferred()
    const started: string[] = []
    const hold = (method: string, sharedControl?: boolean) => {
      const run = () => {
        started.push(method)
        return gate.promise
      }
      return pool.enqueue('env', method, run, 0, undefined, undefined, { sharedControl })
    }
    return { gate, started, hold }
  }

  it('widens a busy queue when support is confirmed and waits at 32', async () => {
    const { gate, started, hold } = heldRequests()
    const calls = Array.from({ length: 8 }, () => hold('git.diff', false))
    calls.push(hold('bots.list', false))
    expect(started).toHaveLength(8)
    calls.push(hold('files.read', true))
    expect(started.slice(8)).toEqual(['bots.list', 'files.read'])
    calls.push(...Array.from({ length: 22 }, () => hold('git.diff')), hold('bots.list'))
    expect(started).toHaveLength(32)
    gate.resolve()
    await Promise.all(calls)
    expect(started).toHaveLength(33)
  })

  it('starts a ninth ordinary request but only four previews on a shared connection', async () => {
    const { gate, started, hold } = heldRequests()
    const calls = [
      ...Array<string>(8).fill('git.diff'),
      'bots.list',
      ...Array<string>(5).fill('files.readPreview')
    ].map((method) => hold(method, true))
    expect(started[8]).toBe('bots.list')
    expect(started.filter((method) => method === 'files.readPreview')).toHaveLength(4)
    gate.resolve()
    await Promise.all(calls)
  })
})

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

  it('keeps foreground and terminal-attach calls unblocked while bots.items.owner.show saturates all 8 slots', async () => {
    const pool = new RuntimeRpcCallQueuePool()
    // Enqueue 10 slow owner.show calls: 8 fill the dedicated lane and 2 wait behind them,
    // without taking any of the 8 default foreground slots or terminal-attach slots.
    const showGates = Array.from({ length: 10 }, deferred)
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
      startedShows: 8,
      foregroundStarted: true,
      attachStarted: true
    })
  })

  it('opens an 8th bots.items.owner.show immediately behind 7 in-flight item reads, queues a 9th FIFO, withdraws aborted waiters, and cleans up on drain', async () => {
    const pool = new RuntimeRpcCallQueuePool(8, 2, 2, 2, 100)
    const started: string[] = []
    const readGates = Array.from({ length: 7 }, deferred)
    const openGate = deferred()
    const tenthGate = deferred()
    const eleventhGate = deferred()

    const firstController = new AbortController()
    const firstAddSpy = vi.spyOn(firstController.signal, 'addEventListener')
    const firstRemoveSpy = vi.spyOn(firstController.signal, 'removeEventListener')
    const ninthController = new AbortController()

    // 7 item reads already in flight (e.g. chat Needs-you rows) occupy 7 of the 8 lane slots.
    const readCalls = readGates.map((gate, index) =>
      pool.enqueue(
        'env-1',
        'bots.items.owner.show',
        async () => {
          started.push(`read-${index + 1}`)
          await gate.promise
        },
        10,
        index === 0 ? firstController.signal : undefined
      )
    )

    expect(started).toEqual(['read-1', 'read-2', 'read-3', 'read-4', 'read-5', 'read-6', 'read-7'])
    expect(firstAddSpy).toHaveBeenCalledTimes(1)
    expect(firstRemoveSpy).toHaveBeenCalledTimes(1)

    // An 8th owner.show (user opening an item) must start immediately with 0 wait.
    const eighthOpen = pool.enqueue(
      'env-1',
      'bots.items.owner.show',
      async () => {
        started.push('open-8')
        await openGate.promise
      },
      10
    )
    expect(started).toEqual([
      'read-1',
      'read-2',
      'read-3',
      'read-4',
      'read-5',
      'read-6',
      'read-7',
      'open-8'
    ])

    // 9th and 10th queue FIFO behind the 8 active slots and fill maxQueuedPerSelector = 2.
    const ninth = pool.enqueue(
      'env-1',
      'bots.items.owner.show',
      async () => {
        started.push('wait-9')
      },
      10,
      ninthController.signal
    )
    const tenth = pool.enqueue(
      'env-1',
      'bots.items.owner.show',
      async () => {
        started.push('wait-10')
        await tenthGate.promise
      },
      10
    )
    expect(started).toHaveLength(8)

    await expect(
      pool.enqueue('env-1', 'bots.items.owner.show', async () => {
        started.push('overflow')
      })
    ).rejects.toBeInstanceOf(RuntimeRpcCallQueueOverloadError)

    const cancelReason = new Error('left item')
    ninthController.abort(cancelReason)
    await expect(ninth).rejects.toBe(cancelReason)

    const eleventh = pool.enqueue(
      'env-1',
      'bots.items.owner.show',
      async () => {
        started.push('wait-11')
        await eleventhGate.promise
      },
      10
    )
    expect(started).toHaveLength(8)

    readGates[0].resolve()
    await readCalls[0]
    expect(started.slice(8)).toEqual(['wait-10'])

    readGates[1].resolve()
    await readCalls[1]
    expect(started.slice(8)).toEqual(['wait-10', 'wait-11'])

    for (const gate of [...readGates.slice(2), openGate, tenthGate, eleventhGate]) {
      gate.resolve()
    }
    await Promise.all([...readCalls.slice(2), eighthOpen, tenth, eleventh])

    // Full retained-byte budget (100) and all 8 slots are available again after the bucket drains.
    let resumedAfterDrain = 0
    const afterDrainBytes = [13, 13, 13, 13, 12, 12, 12, 12]
    const afterDrain = afterDrainBytes.map((bytes) =>
      pool.enqueue(
        'env-1',
        'bots.items.owner.show',
        async () => {
          resumedAfterDrain += 1
        },
        bytes
      )
    )
    expect(resumedAfterDrain).toBe(8)
    await Promise.all(afterDrain)
  })
})

// Perf contract (PR #89188): chat pictures wait in places of their own, so stalled ones never hold
// back a download, a media range or a paged file, which keep their two.
it('starts downloads at once behind stalled chat pictures and never gives pictures their places', async () => {
  const pool = new RuntimeRpcCallQueuePool()
  const gate = deferred()
  const started: string[] = []
  const read = (name: string, chatImage: boolean) =>
    pool.enqueue(
      'env-1',
      'files.readChunk',
      () => {
        started.push(name)
        return gate.promise
      },
      0,
      undefined,
      undefined,
      { chatImage }
    )
  const calls = [1, 2, 3, 4, 5, 6].map((index) => read(`picture-${index}`, true))
  calls.push(...[1, 2, 3].map((index) => read(`download-${index}`, false)))
  const startedWhileStalled = [...started]
  gate.resolve()
  await Promise.all(calls)
  expect(startedWhileStalled).toEqual([
    'picture-1',
    'picture-2',
    'picture-3',
    'picture-4',
    'download-1',
    'download-2'
  ])
})
