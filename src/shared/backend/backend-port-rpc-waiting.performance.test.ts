// Perf contract for backend call waiting (Item 2055, PR 2).
// Guarantees O(N) sender messages posted (2 per call: 1 request + 1 ack, zero retries) at N=10
// and 10N=100, plus a 1,010-call burst on BACKEND_RUNTIME_RPC_LIMITS with exact peak waiting
// counts and zero pending or waiting entries left afterwards.

import { MessageChannel } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from './backend-port-rpc'
import { BACKEND_RUNTIME_RPC_LIMITS } from './backend-service-constants'
import { countIo } from '../testing/operation-count.test-support'

function createCountedPairedPorts(io: ReturnType<typeof countIo>): [BackendPort, BackendPort] {
  const { port1, port2 } = new MessageChannel()
  const wrap = (port: MessageChannel['port1'], countOutbound: boolean): BackendPort => ({
    postMessage: countOutbound
      ? io.wrap('rpc', (message: unknown) => port.postMessage(message))
      : (message: unknown) => port.postMessage(message),
    onMessage: (listener) => {
      port.on('message', listener)
      return () => port.off('message', listener)
    },
    onClose: (listener) => {
      port.on('close', listener)
      return () => port.off('close', listener)
    },
    close: () => port.close()
  })
  return [wrap(port1, true), wrap(port2, false)]
}

describe('BackendPortRpc waiting performance contract', () => {
  let io: ReturnType<typeof countIo> | undefined

  afterEach(() => {
    io?.restore()
    io = undefined
  })

  it('posts exact 2N sender messages at N=10 and N=100 while draining waiters with zero leftover entries', async () => {
    io = countIo()
    for (const { count, expectedRpc, expectedPeakWaiting } of [
      { count: 10, expectedRpc: 20, expectedPeakWaiting: 6 },
      { count: 100, expectedRpc: 200, expectedPeakWaiting: 96 }
    ]) {
      const [clientPort, serverPort] = createCountedPairedPorts(io)
      const releases: (() => void)[] = []
      const limits = { channels: { lane: 4 }, maxWaiting: 256 }
      const server = new BackendPortRpc(
        serverPort,
        'server',
        async (_method, params) => {
          if (releases.length < 4) {
            await new Promise<void>((resolve) => {
              releases.push(resolve)
            })
          }
          return params
        },
        undefined,
        undefined,
        { limits }
      )
      const client = new BackendPortRpc(
        clientPort,
        'client',
        async () => null,
        undefined,
        undefined,
        {
          limits
        }
      )
      try {
        const before = io.read()
        let highestWaiting = 0
        const calls = Array.from({ length: count }, (_, i) => {
          const promise = client.call('lane.work', i)
          highestWaiting = Math.max(highestWaiting, client.waitingCount)
          return promise
        })
        await vi.waitFor(() => expect(releases).toHaveLength(4))
        for (const release of releases) {
          release()
        }
        const results = await Promise.all(calls)
        expect(results).toHaveLength(count)
        expect(io.delta(before), `at N=${count}`).toEqual({ fs: 0, rpc: expectedRpc, sql: 0 })
        expect(highestWaiting, `highest waiting at N=${count}`).toBe(expectedPeakWaiting)
        expect(client.waitingCount, `waiting left at N=${count}`).toBe(0)
        expect(client.pendingCount, `pending left at N=${count}`).toBe(0)
      } finally {
        client.close()
        server.close()
      }
    }
  })

  it('drains a 1,010-call burst on BACKEND_RUNTIME_RPC_LIMITS with 2,020 sender messages, 754 peak waiting, and 0 entries left', async () => {
    io = countIo()
    const [clientPort, serverPort] = createCountedPairedPorts(io)
    const releases: (() => void)[] = []
    const server = new BackendPortRpc(
      serverPort,
      'server',
      async (_method, params) => {
        if (releases.length < 256) {
          await new Promise<void>((resolve) => {
            releases.push(resolve)
          })
        }
        return params
      },
      undefined,
      undefined,
      { limits: BACKEND_RUNTIME_RPC_LIMITS }
    )
    const client = new BackendPortRpc(
      clientPort,
      'client',
      async () => null,
      undefined,
      undefined,
      {
        limits: BACKEND_RUNTIME_RPC_LIMITS
      }
    )
    try {
      const before = io.read()
      let highestWaiting = 0
      const calls = Array.from({ length: 1_010 }, (_, i) => {
        const promise = client.call('runtime-ipc.invoke', i)
        highestWaiting = Math.max(highestWaiting, client.waitingCount)
        return promise
      })
      await vi.waitFor(() => expect(releases).toHaveLength(256))
      for (const release of releases) {
        release()
      }
      const results = await Promise.all(calls)
      expect(results).toEqual(Array.from({ length: 1_010 }, (_, i) => i))
      expect(io.delta(before)).toEqual({ fs: 0, rpc: 2_020, sql: 0 })
      expect(highestWaiting).toBe(754)
      expect(client.waitingCount).toBe(0)
      expect(client.pendingCount).toBe(0)
    } finally {
      client.close()
      server.close()
    }
  })
})
