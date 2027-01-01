import { expect, it, vi } from 'vitest'
import { createPluginWorkerApiTables, createPluginWorkerOrcaApi } from './plugin-worker-orca-api'

const contextA = { branch: 'main', displayName: 'a', terminals: [] }
const contextB = { branch: 'main', displayName: 'b', terminals: [] }

/** A worker's `orca` whose `workspace.readContext` answers when the test says so. */
function worker() {
  const tables = createPluginWorkerApiTables()
  const reads: { answer: (context: unknown) => void; fail: () => void }[] = []
  const orca = createPluginWorkerOrcaApi({
    tables,
    hostCall: (method) =>
      method === 'workspace.readContext'
        ? new Promise((resolve, reject) => {
            reads.push({ answer: resolve, fail: () => reject(new Error('unavailable')) })
          })
        : Promise.resolve(null),
    postToPanels: () => {},
    log: () => {},
    grantedCapabilities: ['workspace:read']
  })
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
  return {
    orca,
    reads,
    /** Orca delivers a `workspace.changed` to the worker. */
    deliver: async (context: unknown) => {
      for (const handler of tables.events.get('workspace.changed') ?? []) {
        void handler({ context })
      }
      await settle()
    },
    answerRead: async (index: number, context: unknown) => {
      reads[index]?.answer(context)
      await settle()
    },
    settle
  }
}

it('starts a handler from the context as it is now, then sends only changes', async () => {
  const { orca, deliver, answerRead } = worker()
  const handler = vi.fn()
  orca.events.on('workspace.changed', handler)
  await answerRead(0, contextA)
  await deliver(contextA)
  await deliver(contextB)
  await deliver({ terminals: [], displayName: 'b', branch: 'main' })

  expect(handler.mock.calls).toEqual([[{ context: contextA }], [{ context: contextB }]])
})

it('keeps each handler to the contexts it has not got yet', async () => {
  const { orca, deliver, answerRead } = worker()
  const first = vi.fn()
  const second = vi.fn()
  orca.events.on('workspace.changed', first)
  await answerRead(0, contextA)
  // The second handler starts while B is in front; Orca then sends A again for it.
  orca.events.on('workspace.changed', second)
  await answerRead(1, contextB)
  await deliver(contextA)

  expect(first.mock.calls).toEqual([[{ context: contextA }]])
  expect(second.mock.calls).toEqual([[{ context: contextB }], [{ context: contextA }]])
})

it('drops its first read when an event arrives before the read answers', async () => {
  const { orca, deliver, answerRead } = worker()
  const handler = vi.fn()
  orca.events.on('workspace.changed', handler)
  await deliver(contextB)
  await answerRead(0, contextA)

  expect(handler.mock.calls).toEqual([[{ context: contextB }]])
})

it('calls nothing after the handler is disposed', async () => {
  const { orca, deliver, answerRead } = worker()
  const handler = vi.fn()
  orca.events.on('workspace.changed', handler).dispose()
  await answerRead(0, contextA)
  await deliver(contextB)

  expect(handler).not.toHaveBeenCalled()
})

it('still hears events when its first read fails', async () => {
  const { orca, reads, deliver, settle } = worker()
  const handler = vi.fn()
  orca.events.on('workspace.changed', handler)
  reads[0]?.fail()
  await settle()
  await deliver(contextA)

  expect(handler.mock.calls).toEqual([[{ context: contextA }]])
})

it('catches a handler that rejects on its first read', async () => {
  const { orca, answerRead, settle } = worker()
  const unhandled = vi.fn()
  process.on('unhandledRejection', unhandled)
  try {
    orca.events.on('workspace.changed', async () => {
      throw new Error('handler failed')
    })
    await answerRead(0, contextA)
    // Node reports an unhandled rejection before the next timer runs.
    await settle()
  } finally {
    process.off('unhandledRejection', unhandled)
  }

  expect(unhandled).not.toHaveBeenCalled()
})
