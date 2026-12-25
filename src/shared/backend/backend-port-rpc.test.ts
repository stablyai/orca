import { MessageChannel } from 'node:worker_threads'
import { describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from './backend-port-rpc'
import { lightweightBackendPortRpcValidator } from './backend-port-rpc-core'
import {
  BACKEND_DOCUMENT_RPC_LIMITS,
  BACKEND_RUNTIME_RPC_LIMITS
} from './backend-service-constants'
import type { BackendChannelLimits } from './backend-port-rpc-limits'
import { BackendRequestSchema } from './backend-service-contract'
import { RuntimeRpcEnvelopeSchema } from '../remote-runtime/rpc/runtime-rpc-envelope'

function createNodePairedPorts(): [BackendPort, BackendPort] {
  const { port1, port2 } = new MessageChannel()
  const wrap = (port: MessageChannel['port1']): BackendPort => ({
    postMessage: (message) => port.postMessage(message),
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
  return [wrap(port1), wrap(port2)]
}

function createLinkedPorts(): [BackendPort, BackendPort] {
  const listenersA = new Set<(message: unknown) => void>()
  const listenersB = new Set<(message: unknown) => void>()
  const closeA = new Set<() => void>()
  const closeB = new Set<() => void>()
  let closed = false

  const closeBoth = (): void => {
    if (closed) {
      return
    }
    closed = true
    for (const fn of Array.from(closeA)) {
      fn()
    }
    for (const fn of Array.from(closeB)) {
      fn()
    }
  }

  const makePort = (
    ownListeners: Set<(message: unknown) => void>,
    peerListeners: Set<(message: unknown) => void>,
    ownClose: Set<() => void>
  ): BackendPort => ({
    postMessage(message: unknown) {
      if (closed) {
        throw new Error('Port is closed.')
      }
      queueMicrotask(() => {
        if (closed) {
          return
        }
        for (const fn of Array.from(peerListeners)) {
          fn(message)
        }
      })
    },
    onMessage(listener) {
      ownListeners.add(listener)
      return () => ownListeners.delete(listener)
    },
    onClose(listener) {
      ownClose.add(listener)
      return () => ownClose.delete(listener)
    },
    close: closeBoth
  })

  return [makePort(listenersA, listenersB, closeA), makePort(listenersB, listenersA, closeB)]
}

describe('BackendPortRpc', () => {
  it('isolates per-channel concurrency so one saturated channel never starves another', async () => {
    const [clientPort, serverPort] = createLinkedPorts()
    const releases: (() => void)[] = []
    const limits = {
      defaultLimit: 2,
      channels: {
        'orchestration-db': 2,
        usage: 2
      }
    }

    const server = new BackendPortRpc(
      serverPort,
      'inc-1',
      async (method) => {
        if (method === 'orchestration-db:write') {
          await new Promise<void>((resolve) => {
            releases.push(resolve)
          })
          return 'db-ok'
        }
        return `ok:${method}`
      },
      undefined,
      undefined,
      { limits }
    )

    const client = new BackendPortRpc(
      clientPort,
      'renderer',
      async () => null,
      undefined,
      'inc-1',
      { limits }
    )

    // Saturate orchestration-db channel completely (2/2 in flight).
    const db1 = client.call('orchestration-db:write')
    const db2 = client.call('orchestration-db:write')
    await expect(client.call('orchestration-db:write')).rejects.toThrow(
      /Too many orchestration-db requests/
    )

    // Other configured channels and the default bucket still proceed immediately.
    await expect(client.call('usage:getSummary')).resolves.toBe('ok:usage:getSummary')
    await expect(client.call('other:ping')).resolves.toBe('ok:other:ping')

    // Releasing orchestration-db frees its credits for subsequent requests.
    for (const release of releases) {
      release()
    }
    await expect(Promise.all([db1, db2])).resolves.toEqual(['db-ok', 'db-ok'])
    await expect(client.call('orchestration-db:read')).resolves.toBe('ok:orchestration-db:read')

    client.close()
    server.close()
  })

  it('probes in-flight silence without killing healthy slow calls, catches wedged peers, and never polls while idle', async () => {
    vi.useFakeTimers()
    try {
      const [clientPort, serverPort] = createLinkedPorts()
      let releaseSlow: (() => void) | undefined
      const onStall = vi.fn()

      const server = new BackendPortRpc(serverPort, 'inc-1', async (method) => {
        if (method === 'usage:slowScan') {
          await new Promise<void>((resolve) => {
            releaseSlow = resolve
          })
        }
        return 'ok'
      })

      const client = new BackendPortRpc(
        clientPort,
        'renderer',
        async () => null,
        undefined,
        'inc-1',
        { stallTimeoutMs: 5_000, probeTimeoutMs: 1_000, onStall }
      )

      // Idle: hours pass with zero stall triggers or probes.
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(onStall).not.toHaveBeenCalled()

      // Healthy slow scan (> stallTimeoutMs): server answers { ping } with { pong } so it is never killed.
      const slow = client.call('usage:slowScan')
      await vi.advanceTimersByTimeAsync(20_000)
      expect(onStall).not.toHaveBeenCalled()
      releaseSlow?.()
      await expect(slow).resolves.toBe('ok')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(onStall).not.toHaveBeenCalled()

      // Active stream keeps stall check armed until ended, and peer activity extends deadline.
      const endStream = client.beginStream()
      await vi.advanceTimersByTimeAsync(4_000)
      client.notePeerActivity()
      await vi.advanceTimersByTimeAsync(4_000)
      expect(onStall).not.toHaveBeenCalled()
      endStream()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(onStall).not.toHaveBeenCalled()

      // Wedged peer (ignores requests and probes): triggers onStall at stallTimeoutMs + probeTimeoutMs.
      const wedgedOnStall = vi.fn()
      const wedgedPort: BackendPort = {
        postMessage() {},
        onMessage: () => () => {},
        onClose: () => () => {},
        close() {}
      }
      const wedgedClient = new BackendPortRpc(
        wedgedPort,
        'renderer',
        async () => null,
        undefined,
        'inc-1',
        { stallTimeoutMs: 5_000, probeTimeoutMs: 1_000, onStall: wedgedOnStall }
      )
      const hung = wedgedClient.call('usage:hang')
      const hungRejection = expect(hung).rejects.toThrow(/disconnected/i)
      await vi.advanceTimersByTimeAsync(5_999)
      expect(wedgedOnStall).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(wedgedOnStall).toHaveBeenCalledTimes(1)
      wedgedClient.close()
      await hungRejection

      client.close()
      server.close()
    } finally {
      vi.useRealTimers()
    }
  })
})

it('rejects a burst on one channel without disconnecting other calls', async () => {
  const [a, b] = createLinkedPorts()
  const server = new BackendPortRpc(b, 'one', async (method) => method, undefined, undefined, {
    limits: { channels: { pty: 2 }, requestsPerSecond: { pty: 1 } }
  })
  const client = new BackendPortRpc(a, 'renderer', async () => null)
  const now = vi.spyOn(performance, 'now').mockReturnValue(1_000)
  try {
    await expect(client.call('pty:writeAccepted')).resolves.toBe('pty:writeAccepted')
    await expect(client.call('pty:writeAccepted')).rejects.toThrow('Too many pty')
    await expect(client.call('claudeUsage:getSummary')).resolves.toBe('claudeUsage:getSummary')

    now.mockReturnValue(2_000)
    await expect(client.call('pty:writeAccepted')).resolves.toBe('pty:writeAccepted')
  } finally {
    now.mockRestore()
    server.close()
  }
})

it('lightweight preload RPC validator matches Zod request and response envelope parsing', () => {
  const responseCases: unknown[] = [
    { id: '1', ok: true, result: { a: 1 }, _meta: { runtimeId: 'r1', extra: 1 }, extra: 2 },
    { id: '2', ok: true, result: undefined, _meta: { runtimeId: 'r1' } },
    { id: '2b', ok: true, _meta: { runtimeId: 'r1' } },
    {
      id: '3',
      ok: false,
      error: { code: 'err', message: 'boom', data: { x: 1 }, extra: true },
      _meta: { runtimeId: null, extra: true },
      extra: true
    },
    { id: '4', ok: false, error: { code: 'err', message: 'boom' } },
    { id: '4b', ok: false, error: { code: 'err', message: 'boom' }, _meta: undefined },
    { _keepalive: true, extra: 1 },
    { id: '3b', ok: true, _keepalive: true },
    { id: '5', ok: true, _meta: { runtimeId: null } },
    { id: '6', ok: false, error: { code: 123, message: 'bad' } },
    null,
    ['not', 'an', 'object']
  ]
  for (const input of responseCases) {
    const zodResult = RuntimeRpcEnvelopeSchema.safeParse(input)
    const expected = zodResult.success ? zodResult.data : null
    expect(lightweightBackendPortRpcValidator.parseResponse(input)).toEqual(expected)
  }
  expect(
    lightweightBackendPortRpcValidator.parseResponse(
      Object.create({ id: '7', ok: true, result: 1, _meta: { runtimeId: 'r1' } })
    )
  ).toBeNull()

  const requestCases: unknown[] = [
    { id: '1', method: 'claudeUsage:getSummary', params: { range: '7d' }, extra: 1 },
    { id: '2', method: 'ping' },
    { id: '', method: 'ping' },
    { id: 'a'.repeat(129), method: 'ping' },
    { id: '3', method: '' },
    { id: '4', method: 'm'.repeat(129) },
    null,
    []
  ]
  for (const input of requestCases) {
    const zodResult = BackendRequestSchema.safeParse(input)
    const expected = zodResult.success ? zodResult.data : null
    expect(lightweightBackendPortRpcValidator.parseRequest(input)).toEqual(expected)
  }
  expect(
    lightweightBackendPortRpcValidator.parseRequest(Object.create({ id: '5', method: 'ping' }))
  ).toBeNull()
})

describe('BackendPortRpc call waiting over real paired MessagePorts', () => {
  function startPair(
    serverInvoke: (method: string, params: unknown) => Promise<unknown>,
    limits: BackendChannelLimits | undefined,
    options?: { onDisconnect?: () => void; wrapClientPort?: (port: BackendPort) => BackendPort }
  ) {
    const [rawA, rawB] = createNodePairedPorts()
    const portA = options?.wrapClientPort ? options.wrapClientPort(rawA) : rawA
    const rpcOpts = limits ? { limits } : undefined
    const server = new BackendPortRpc(
      rawB,
      'server',
      serverInvoke,
      options?.onDisconnect,
      undefined,
      rpcOpts
    )
    const client = new BackendPortRpc(
      portA,
      'client',
      async () => null,
      options?.onDisconnect,
      undefined,
      rpcOpts
    )
    return {
      client,
      server,
      close() {
        client.close()
        server.close()
      }
    }
  }

  it('delivers 1,010 calls in order with 256 held open from each end without closing the port', async () => {
    for (const direction of ['client-to-server', 'server-to-client'] as const) {
      const [portA, portB] = createNodePairedPorts()
      const releases: (() => void)[] = []
      const arrived: number[] = []
      let closedUnexpectedly = false
      const receiver = async (_m: string, params: unknown) => {
        const seq = typeof params === 'number' ? params : -1
        arrived.push(seq)
        if (releases.length < 256) {
          await new Promise<void>((resolve) => void releases.push(resolve))
        }
        return seq
      }
      const onDisconnect = () => {
        closedUnexpectedly = true
      }
      const peerA = new BackendPortRpc(
        portA,
        'peer-a',
        direction === 'server-to-client' ? receiver : async () => null,
        onDisconnect,
        undefined,
        { limits: BACKEND_RUNTIME_RPC_LIMITS }
      )
      const peerB = new BackendPortRpc(
        portB,
        'peer-b',
        direction === 'client-to-server' ? receiver : async () => null,
        onDisconnect,
        undefined,
        { limits: BACKEND_RUNTIME_RPC_LIMITS }
      )
      const sender = direction === 'client-to-server' ? peerA : peerB
      try {
        const calls = Array.from({ length: 1_010 }, (_, i) => sender.call('runtime-ipc.invoke', i))
        await vi.waitFor(() => expect(releases).toHaveLength(256))
        releases.forEach((release) => release())
        expect(await Promise.all(calls)).toEqual(Array.from({ length: 1_010 }, (_, i) => i))
        expect(arrived).toEqual(Array.from({ length: 1_010 }, (_, i) => i))
        expect(closedUnexpectedly).toBe(false)
      } finally {
        peerA.close()
        peerB.close()
      }
    }
  })

  it('drops cancelled waiters without posting and rejects every waiter when the port closes', async () => {
    const postedBySender: unknown[] = []
    const releases: (() => void)[] = []
    const arrived: string[] = []
    const pair = startPair(
      async (_method, params) => {
        const label = String(params)
        arrived.push(label)
        if (label.startsWith('held-') || label === 'extra-held') {
          await new Promise<void>((resolve) => void releases.push(resolve))
        }
        return label
      },
      BACKEND_RUNTIME_RPC_LIMITS,
      {
        wrapClientPort: (port) => ({
          ...port,
          postMessage(message) {
            postedBySender.push(message)
            port.postMessage(message)
          }
        })
      }
    )

    try {
      const held = Array.from({ length: 256 }, (_, i) =>
        pair.client.call('runtime-ipc.invoke', `held-${i}`)
      )
      await vi.waitFor(() => expect(releases).toHaveLength(256))
      const postedBeforeWaiters = postedBySender.length

      const cancelController = new AbortController()
      const cancelledWaiter = pair.client.call(
        'runtime-ipc.invoke',
        'cancelled-waiter',
        cancelController.signal
      )
      const keptWaiter = pair.client.call('runtime-ipc.invoke', 'kept-waiter')

      // Cancel while waiting: nothing posted, rejects as AbortError, next waiter proceeds.
      cancelController.abort()
      await expect(cancelledWaiter).rejects.toMatchObject({
        name: 'AbortError',
        message: 'The request was cancelled.'
      })
      expect(postedBySender.length).toBe(postedBeforeWaiters)
      expect(pair.client.waitingCount).toBe(1)

      releases.shift()!()
      await expect(keptWaiter).resolves.toBe('kept-waiter')
      expect(arrived).not.toContain('cancelled-waiter')
      expect(arrived).toContain('kept-waiter')
      expect(pair.client.waitingCount).toBe(0)

      // Re-fill to 256, queue two waiters, then close port: every waiter rejects as disconnected.
      const extraHeld = pair.client.call('runtime-ipc.invoke', 'extra-held')
      await vi.waitFor(() => expect(arrived).toContain('extra-held'))
      const closeWaiter1 = pair.client.call('runtime-ipc.invoke', 'close-waiter-1')
      const closeWaiter2 = pair.client.call('runtime-ipc.invoke', 'close-waiter-2')
      expect(pair.client.waitingCount).toBe(2)
      const heldResults = Promise.allSettled([...held, extraHeld])
      pair.client.close()
      await expect(closeWaiter1).rejects.toThrow(/Orca disconnected/)
      await expect(closeWaiter2).rejects.toThrow(/Orca disconnected/)
      expect(pair.client.waitingCount).toBe(0)
      expect(pair.client.pendingCount).toBe(0)
      await heldResults
    } finally {
      pair.close()
    }
  })

  it('posts ack before the next waiting call and never strands a caller when posting ack throws', async () => {
    const posted: unknown[] = []
    const releases: (() => void)[] = []
    let throwOnAck = false
    const pair = startPair(
      async (_m, params) => {
        await new Promise<void>((resolve) => void releases.push(resolve))
        return params
      },
      { channels: { lane: 1 }, maxWaiting: 4 },
      {
        wrapClientPort: (port) => ({
          ...port,
          postMessage(message) {
            posted.push(message)
            if (throwOnAck && typeof message === 'object' && message !== null && 'ack' in message) {
              throw new Error('ack write failed')
            }
            port.postMessage(message)
          }
        })
      }
    )

    try {
      const first = pair.client.call('lane.one', 1)
      const second = pair.client.call('lane.two', 2)
      await vi.waitFor(() => expect(releases).toHaveLength(1))
      releases.shift()!()
      await expect(first).resolves.toBe(1)
      await vi.waitFor(() => expect(releases).toHaveLength(1))

      const ackIndex = posted.findIndex(
        (m) => typeof m === 'object' && m !== null && 'ack' in m && m.ack === '1'
      )
      const secondReqIndex = posted.findIndex(
        (m) => typeof m === 'object' && m !== null && 'id' in m && m.id === '2'
      )
      expect(ackIndex).toBeGreaterThan(-1)
      expect(secondReqIndex).toBe(ackIndex + 1)

      throwOnAck = true
      releases.shift()!()
      await expect(second).rejects.toThrow(/Orca disconnected/)
    } finally {
      pair.close()
    }
  })

  it('guards: ports without maxWaiting, 257th runtime-subscribe, and lanes at maxWaiting ceiling still reject', async () => {
    for (const [limits, method, limit, idleExempt] of [
      [undefined, 'usage.call', 32, false],
      [BACKEND_DOCUMENT_RPC_LIMITS, 'terminalPreview:open', 32, false],
      [BACKEND_RUNTIME_RPC_LIMITS, 'runtime-subscribe.start', 256, true]
    ] as const) {
      const releases: (() => void)[] = []
      const pair = startPair(async () => {
        await new Promise<void>((resolve) => void releases.push(resolve))
        return null
      }, limits)
      try {
        const callOpts = idleExempt ? { idleExempt: true } : undefined
        const held = Array.from({ length: limit }, () =>
          pair.client.call(method, undefined, undefined, callOpts)
        )
        await vi.waitFor(() => expect(releases).toHaveLength(limit))
        await expect(pair.client.call(method, undefined, undefined, callOpts)).rejects.toThrow(
          /Too many/
        )
        releases.forEach((r) => r())
        await Promise.all(held)
      } finally {
        pair.close()
      }
    }

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const releases: (() => void)[] = []
    const pair = startPair(
      async (_m, params) => {
        await new Promise<void>((resolve) => void releases.push(resolve))
        return params
      },
      { channels: { lane: 2 }, maxWaiting: 2 }
    )
    try {
      const calls = [1, 2, 3, 4].map((n) => pair.client.call('lane.a', n))
      await vi.waitFor(() => expect(releases).toHaveLength(2))
      await expect(pair.client.call('lane.a', 5)).rejects.toThrow(/Too many lane requests/)
      await expect(pair.client.call('lane.a', 6)).rejects.toThrow(/Too many lane requests/)
      expect(warn).toHaveBeenCalledTimes(1)
      releases.splice(0).forEach((r) => r())
      await vi.waitFor(() => expect(releases).toHaveLength(2))
      releases.splice(0).forEach((r) => r())
      await expect(Promise.all(calls)).resolves.toEqual([1, 2, 3, 4])
      expect(pair.client.waitingCount).toBe(0)
    } finally {
      warn.mockRestore()
      pair.close()
    }
  })

  it('preserves arrival order across first, middle, and last waiter cancels plus new calls added during drain', async () => {
    const releases: (() => void)[] = []
    const arrived: string[] = []
    const pair = startPair(
      async (_m, params) => {
        const label = String(params)
        arrived.push(label)
        if (label.startsWith('held-') || label === 'w1') {
          await new Promise<void>((resolve) => void releases.push(resolve))
        }
        return label
      },
      { channels: { lane: 2 }, maxWaiting: 16 }
    )
    try {
      const held0 = pair.client.call('lane.a', 'held-0')
      const held1 = pair.client.call('lane.a', 'held-1')
      await vi.waitFor(() => expect(releases).toHaveLength(2))

      const cancelFirst = new AbortController()
      const cancelMiddle = new AbortController()
      const cancelLast = new AbortController()
      const w0 = pair.client.call('lane.a', 'w0', cancelFirst.signal)
      const w1 = pair.client.call('lane.a', 'w1')
      const w2 = pair.client.call('lane.a', 'w2', cancelMiddle.signal)
      const w3 = pair.client.call('lane.a', 'w3')
      const w4 = pair.client.call('lane.a', 'w4', cancelLast.signal)

      cancelFirst.abort()
      cancelMiddle.abort()
      cancelLast.abort()
      await expect(w0).rejects.toMatchObject({ name: 'AbortError' })
      await expect(w2).rejects.toMatchObject({ name: 'AbortError' })
      await expect(w4).rejects.toMatchObject({ name: 'AbortError' })
      expect(pair.client.waitingCount).toBe(2)

      releases.shift()!()
      await vi.waitFor(() => expect(arrived).toContain('w1'))
      const late1 = pair.client.call('lane.a', 'late-1')
      const late2 = pair.client.call('lane.a', 'late-2')
      expect(pair.client.waitingCount).toBe(3)

      releases.splice(0).forEach((release) => release())
      await expect(Promise.all([held0, held1, w1, w3, late1, late2])).resolves.toEqual([
        'held-0',
        'held-1',
        'w1',
        'w3',
        'late-1',
        'late-2'
      ])
      expect(arrived).toEqual(['held-0', 'held-1', 'w1', 'w3', 'late-1', 'late-2'])
      expect(pair.client.waitingCount).toBe(0)
      expect(pair.client.pendingCount).toBe(0)
    } finally {
      pair.close()
    }
  })
})
