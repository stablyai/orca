import { describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from './backend-port-rpc'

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

  it('coalesces unacked event frames, deduplicates stale seqs, shares concurrent subscribes, and cleans up on close', async () => {
    const [clientPort, serverPort] = createLinkedPorts()
    const clientSent: unknown[] = []
    const origPost = clientPort.postMessage.bind(clientPort)
    clientPort.postMessage = (msg: unknown) => {
      clientSent.push(msg)
      origPost(msg)
    }

    const calls: string[] = []
    const server = new BackendPortRpc(serverPort, 'inc-1', async (method, params) => {
      calls.push(`${method}:${JSON.stringify(params)}`)
      return null
    })
    const client = new BackendPortRpc(clientPort, 'desktop', async () => null, undefined, 'inc-1')

    const seenA: { data: unknown; seq: number }[] = []
    const seenB: { data: unknown; seq: number }[] = []
    const [unsubA, unsubB] = await Promise.all([
      client.subscribe('catalog', 'changed', (data, seq) => seenA.push({ data, seq })),
      client.subscribe('catalog', 'changed', (data, seq) => seenB.push({ data, seq }))
    ])
    expect(calls).toEqual(['catalog.subscribe:{"event":"changed"}'])

    const acksBeforeEvents = clientSent.filter(
      (msg) => typeof msg === 'object' && msg !== null && 'ack' in msg
    ).length

    // Three synchronous emissions in one microtask coalesce to one latest-state frame.
    server.emitEvent('catalog', 'changed', { rev: 1 })
    server.emitEvent('catalog', 'changed', { rev: 2 })
    server.emitEvent('catalog', 'changed', { rev: 3 })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))

    expect(seenA).toEqual([{ data: { rev: 3 }, seq: 1 }])
    expect(seenB).toEqual([{ data: { rev: 3 }, seq: 1 }])
    // Events are never acked.
    const acksAfterEvents = clientSent.filter(
      (msg) => typeof msg === 'object' && msg !== null && 'ack' in msg
    ).length
    expect(acksAfterEvents).toBe(acksBeforeEvents)

    // Stale or duplicate seq frames are ignored; a higher seq delivers.
    serverPort.postMessage({ event: 'changed', channel: 'catalog', seq: 1, data: { rev: 0 } })
    serverPort.postMessage({ event: 'changed', channel: 'catalog', seq: 2, data: { rev: 4 } })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(seenA).toEqual([
      { data: { rev: 3 }, seq: 1 },
      { data: { rev: 4 }, seq: 2 }
    ])

    // Unsubscribing one listener keeps the subscription active; unsubscribing the last sends unsubscribe.
    unsubA()
    expect(calls).toHaveLength(1)
    unsubB()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(calls).toEqual([
      'catalog.subscribe:{"event":"changed"}',
      'catalog.unsubscribe:{"event":"changed"}'
    ])

    // Late event arriving after unsubscribe is dropped without closing the port.
    server.emitEvent('catalog', 'changed', { rev: 5 })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    await expect(client.call('catalog.ping')).resolves.toBeNull()

    // Close rejects pending calls with backend_unavailable and drops queued coalesced events.
    server.emitEvent('catalog', 'changed', { rev: 6 })
    client.close()
    await expect(client.call('catalog.ping')).rejects.toMatchObject({
      code: 'backend_unavailable'
    })
    server.close()
  })

  it('resubscribes cleanly when unsubscribe runs while an earlier subscribe RPC is still in flight', async () => {
    const [clientPort, serverPort] = createLinkedPorts()
    const calls: string[] = []
    let releaseFirstSubscribe: (() => void) | undefined
    const server = new BackendPortRpc(serverPort, 'inc-1', async (method) => {
      calls.push(method)
      if (calls.length === 1 && method === 'catalog.subscribe') {
        await new Promise<void>((resolve) => {
          releaseFirstSubscribe = resolve
        })
      }
      return null
    })
    const client = new BackendPortRpc(clientPort, 'desktop', async () => null, undefined, 'inc-1')

    const fnA = vi.fn()
    const subA = client.subscribe('catalog', 'changed', fnA)
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(calls).toEqual(['catalog.subscribe'])

    // Unsubscribe A while its subscribe RPC is still in flight, then subscribe B immediately.
    client.unsubscribe('catalog', 'changed', fnA)
    const seenB: unknown[] = []
    const subB = client.subscribe('catalog', 'changed', (data) => seenB.push(data))
    releaseFirstSubscribe?.()
    const [unsubA, unsubB] = await Promise.all([subA, subB])
    expect(calls).toEqual(['catalog.subscribe', 'catalog.unsubscribe', 'catalog.subscribe'])

    server.emitEvent('catalog', 'changed', { rev: 1 })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(fnA).not.toHaveBeenCalled()
    expect(seenB).toEqual([{ rev: 1 }])

    unsubA()
    unsubB()
    client.close()
    server.close()
  })
})
