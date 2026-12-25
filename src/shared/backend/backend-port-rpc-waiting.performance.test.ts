// Perf contract for backend call waiting (PR #77317).
// Guarantees O(N) sender messages posted (2 per call: 1 request + 1 ack, zero retries) and O(1)
// wait-queue Set iterator creation (1 per fill) when draining N=10, N=100, and N=4,096 waiting
// calls, plus a 1,010-call burst on BACKEND_RUNTIME_RPC_LIMITS with zero entries left afterwards.

import { MessageChannel } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendChannelLimits, type BackendPort } from './backend-port-rpc'
import { BACKEND_RUNTIME_RPC_LIMITS } from './backend-service-constants'
import { countIo } from '../testing/operation-count.test-support'

function createCountedPairedPorts(io: ReturnType<typeof countIo>): [BackendPort, BackendPort] {
  const { port1, port2 } = new MessageChannel()
  const wrap = (port: MessageChannel['port1'], countOutbound: boolean): BackendPort => ({
    postMessage: countOutbound
      ? io.wrap('rpc', (message: unknown) => port.postMessage(message))
      : (message: unknown) => port.postMessage(message),
    onMessage: (listener) => (port.on('message', listener), () => port.off('message', listener)),
    onClose: (listener) => (port.on('close', listener), () => port.off('close', listener)),
    close: () => port.close()
  })
  return [wrap(port1, true), wrap(port2, false)]
}

async function runWaitingBurst(
  io: ReturnType<typeof countIo>,
  args: { method: string; limit: number; total: number; limits: BackendChannelLimits }
) {
  const [clientPort, serverPort] = createCountedPairedPorts(io)
  const releases: (() => void)[] = []
  let allHeld!: () => void
  const heldReady = new Promise<void>((resolve) => {
    allHeld = resolve
  })
  const server = new BackendPortRpc(
    serverPort,
    'server',
    async (_method, params) => {
      if (releases.length < args.limit) {
        await new Promise<void>((resolve) => {
          releases.push(resolve)
          if (releases.length === args.limit) {
            allHeld()
          }
        })
      }
      return params
    },
    undefined,
    undefined,
    { limits: args.limits }
  )
  const client = new BackendPortRpc(clientPort, 'client', async () => null, undefined, undefined, {
    limits: args.limits
  })
  const setValuesSpy = vi.spyOn(Set.prototype, 'values')
  const setIterSpy = vi.spyOn(Set.prototype, Symbol.iterator)
  try {
    const before = io.read()
    let highestWaiting = 0
    const calls = Array.from({ length: args.total }, (_, i) => {
      const promise = client.call(args.method, i)
      highestWaiting = Math.max(highestWaiting, client.waitingCount)
      return promise
    })
    await heldReady
    releases.forEach((release) => release())
    const results = await Promise.all(calls)
    return {
      results,
      ioDelta: io.delta(before),
      iteratorsCreated: setValuesSpy.mock.calls.length + setIterSpy.mock.calls.length,
      highestWaiting,
      waitingLeft: client.waitingCount,
      pendingLeft: client.pendingCount
    }
  } finally {
    setValuesSpy.mockRestore()
    setIterSpy.mockRestore()
    client.close()
    server.close()
  }
}

describe('BackendPortRpc waiting performance contract', () => {
  let io: ReturnType<typeof countIo> | undefined

  afterEach(() => {
    io?.restore()
    io = undefined
  })

  it('posts exact 2N sender messages and creates one Set iterator per fill at N=10, N=100, and N=4,096 waiting calls', async () => {
    io = countIo()
    const limits = { channels: { lane: 4 }, maxWaiting: 4_096 }
    for (const { waiting, expectedRpc } of [
      { waiting: 10, expectedRpc: 28 },
      { waiting: 100, expectedRpc: 208 },
      { waiting: 4_096, expectedRpc: 8_200 }
    ]) {
      const run = await runWaitingBurst(io, {
        method: 'lane.work',
        limit: 4,
        total: 4 + waiting,
        limits
      })
      expect(run.results).toHaveLength(4 + waiting)
      expect(run.ioDelta, `at waiting=${waiting}`).toEqual({ fs: 0, rpc: expectedRpc, sql: 0 })
      expect(run.iteratorsCreated, `Set iterators created at waiting=${waiting}`).toBe(1)
      expect(run.highestWaiting, `highest waiting at waiting=${waiting}`).toBe(waiting)
      expect(run.waitingLeft, `waiting left at waiting=${waiting}`).toBe(0)
      expect(run.pendingLeft, `pending left at waiting=${waiting}`).toBe(0)
    }
  })

  it('drains a 1,010-call burst on BACKEND_RUNTIME_RPC_LIMITS with 2,020 sender messages, 1 Set iterator, 754 peak waiting, and 0 entries left', async () => {
    io = countIo()
    const run = await runWaitingBurst(io, {
      method: 'runtime-ipc.invoke',
      limit: 256,
      total: 1_010,
      limits: BACKEND_RUNTIME_RPC_LIMITS
    })
    expect(run.results).toEqual(Array.from({ length: 1_010 }, (_, i) => i))
    expect(run.ioDelta).toEqual({ fs: 0, rpc: 2_020, sql: 0 })
    expect(run.iteratorsCreated).toBe(1)
    expect(run.highestWaiting).toBe(754)
    expect(run.waitingLeft).toBe(0)
    expect(run.pendingLeft).toBe(0)
  })
})
