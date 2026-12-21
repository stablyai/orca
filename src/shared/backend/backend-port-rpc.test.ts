import { describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from './backend-port-rpc'
import { lightweightBackendPortRpcValidator } from './backend-port-rpc-core'
import { BackendRequestSchema } from './backend-service-contract'
import { RuntimeRpcEnvelopeSchema } from '../remote-runtime/rpc/runtime-rpc-envelope'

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
