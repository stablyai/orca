// Loopback TCP proxy with a shared per-direction FIFO bandwidth/RTT shaper and a pre-auth dial gate.
import net, { type AddressInfo, type Socket } from 'node:net'
import { once } from 'node:events'

export type ShapedTcpProxyOptions = {
  targetHost?: string
  targetPort: number
  bytesPerSecond?: number
  oneWayLatencyMs?: number
}

export type PreAuthGateObservation = {
  connectionId: number
  openedAt: number
  closedByClientAt: number | null
  heldMs: number
  timedOutByClient: boolean
}

type QueuedDelivery = {
  dueAt: number
  deliver: () => void
}

type DirectionFifo = {
  nextAt: number
  queue: QueuedDelivery[]
  timer: ReturnType<typeof setTimeout> | null
}

export type ShapedTcpProxy = {
  readonly port: number
  readonly host: string
  setShaping: (enabled: boolean) => void
  /** Holds the next fresh TCP connection before forwarding bytes so real client dial timeouts fire. */
  armPreAuthGate: () => Promise<PreAuthGateObservation>
  releasePreAuthGate: () => void
  getStats: () => {
    upstreamBytes: number
    maxUpstreamWaitMs: number
    totalConnections: number
    activeConnections: number
  }
  close: () => Promise<void>
}

export async function startShapedTcpProxy(options: ShapedTcpProxyOptions): Promise<ShapedTcpProxy> {
  const targetHost = options.targetHost ?? '127.0.0.1'
  const targetPort = options.targetPort
  const bytesPerSecond = options.bytesPerSecond ?? 350_000
  const oneWayLatencyMs = options.oneWayLatencyMs ?? 110

  const sockets = new Set<Socket>()
  const backpressureTimers = new Set<ReturnType<typeof setTimeout>>()
  const upstream: DirectionFifo = { nextAt: 0, queue: [], timer: null }
  const downstream: DirectionFifo = { nextAt: 0, queue: [], timer: null }

  let shaping = false
  let upstreamBytes = 0
  let maxUpstreamWaitMs = 0
  let totalConnections = 0
  let activeConnections = 0

  type PendingGate = {
    resolve: (obs: PreAuthGateObservation) => void
    heldSocket: Socket | null
    openedAt: number
    connectionId: number
    settled: boolean
  }
  let preAuthGate: PendingGate | null = null

  function trackSocket(socket: Socket): Socket {
    sockets.add(socket)
    socket.setNoDelay(true)
    socket.on('error', () => socket.destroy())
    socket.once('close', () => sockets.delete(socket))
    return socket
  }

  function drainFifo(fifo: DirectionFifo): void {
    fifo.timer = null
    const now = Date.now()
    while (fifo.queue.length > 0 && fifo.queue[0]!.dueAt <= now) {
      fifo.queue.shift()!.deliver()
    }
    if (fifo.queue.length > 0) {
      const wait = Math.max(1, Math.ceil(fifo.queue[0]!.dueAt - Date.now()))
      fifo.timer = setTimeout(() => drainFifo(fifo), wait)
    }
  }

  function enqueue(
    fifo: DirectionFifo,
    byteLength: number,
    isUpstream: boolean,
    deliver: () => void
  ): number {
    if (!shaping) {
      deliver()
      return 0
    }
    const now = Date.now()
    const waitMs = Math.max(0, fifo.nextAt - now)
    const serializationMs = (byteLength / bytesPerSecond) * 1000
    fifo.nextAt = Math.max(fifo.nextAt, now) + serializationMs
    if (isUpstream) {
      upstreamBytes += byteLength
      if (waitMs > maxUpstreamWaitMs) {
        maxUpstreamWaitMs = waitMs
      }
    }
    fifo.queue.push({ dueAt: fifo.nextAt + oneWayLatencyMs, deliver })
    if (fifo.queue.length === 1 && fifo.timer === null) {
      drainFifo(fifo)
    }
    return fifo.nextAt - now
  }

  function bridgeSocket(client: Socket): void {
    const backend = trackSocket(net.connect(targetPort, targetHost))
    activeConnections += 1
    let countedClosed = false
    const onClosed = (): void => {
      if (!countedClosed) {
        countedClosed = true
        activeConnections = Math.max(0, activeConnections - 1)
      }
    }

    client.on('data', (chunk: Buffer) => {
      const copy = Buffer.from(chunk)
      const queueDepthMs = enqueue(upstream, copy.length, true, () => {
        if (!backend.destroyed) {
          backend.write(copy)
        }
      })
      // Bound the outer upload queue once the initial 2 MB burst fills the shared link.
      if (shaping && copy.length >= 16_384 && upstreamBytes >= 2_000_000 && queueDepthMs > 330) {
        client.pause()
        const timer = setTimeout(
          () => {
            backpressureTimers.delete(timer)
            if (!client.destroyed) {
              client.resume()
            }
          },
          Math.max(1, Math.ceil(queueDepthMs - 330))
        )
        backpressureTimers.add(timer)
      }
    })

    backend.on('data', (chunk: Buffer) => {
      const copy = Buffer.from(chunk)
      enqueue(downstream, copy.length, false, () => {
        if (!client.destroyed) {
          client.write(copy)
        }
      })
    })

    client.once('end', () => {
      enqueue(upstream, 0, true, () => {
        if (!backend.destroyed) {
          backend.end()
        }
      })
    })
    backend.once('end', () => {
      enqueue(downstream, 0, false, () => {
        if (!client.destroyed) {
          client.end()
        }
      })
    })
    client.once('close', () => {
      onClosed()
      if (!backend.destroyed) {
        backend.destroy()
      }
    })
    backend.once('close', () => {
      onClosed()
      if (!client.destroyed) {
        client.destroy()
      }
    })
  }

  function settleGate(gate: PendingGate, timedOutByClient: boolean): void {
    if (gate.settled) {
      return
    }
    gate.settled = true
    if (preAuthGate === gate) {
      preAuthGate = null
    }
    const closedAt = timedOutByClient ? Date.now() : null
    gate.resolve({
      connectionId: gate.connectionId,
      openedAt: gate.openedAt,
      closedByClientAt: closedAt,
      heldMs: gate.openedAt > 0 ? (closedAt ?? Date.now()) - gate.openedAt : 0,
      timedOutByClient
    })
  }

  const server = net.createServer((client) => {
    trackSocket(client)
    const connectionId = ++totalConnections
    if (preAuthGate && !preAuthGate.heldSocket && !preAuthGate.settled) {
      const gate = preAuthGate
      gate.heldSocket = client
      gate.connectionId = connectionId
      gate.openedAt = Date.now()
      // Forward only the HTTP 101 WebSocket upgrade so ws's 12s handshakeTimeout completes, then
      // hold all post-upgrade E2EE frames so dialRemoteRuntimeSubscription's real 15,000ms timer fires.
      const backend = trackSocket(net.connect(targetPort, targetHost))
      let upgraded = false
      let respBuf = Buffer.alloc(0)
      client.on('data', (chunk: Buffer) => {
        if (!upgraded && !backend.destroyed) {
          backend.write(chunk)
        }
      })
      backend.on('data', (chunk: Buffer) => {
        if (upgraded) {
          return
        }
        respBuf = Buffer.concat([respBuf, chunk])
        const headerEnd = respBuf.indexOf('\r\n\r\n')
        if (headerEnd !== -1) {
          upgraded = true
          if (!client.destroyed) {
            client.write(respBuf.subarray(0, headerEnd + 4))
          }
        }
      })
      client.once('close', () => {
        if (!backend.destroyed) {
          backend.destroy()
        }
        settleGate(gate, true)
      })
      return
    }
    bridgeSocket(client)
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listening TCP server returns AddressInfo.
  const { port } = server.address() as AddressInfo

  return {
    port,
    host: '127.0.0.1',
    setShaping(enabled: boolean): void {
      shaping = enabled
      if (!enabled) {
        upstream.nextAt = 0
        downstream.nextAt = 0
      }
    },
    armPreAuthGate(): Promise<PreAuthGateObservation> {
      if (preAuthGate && !preAuthGate.settled) {
        preAuthGate.heldSocket?.destroy()
        settleGate(preAuthGate, false)
      }
      return new Promise<PreAuthGateObservation>((resolve) => {
        preAuthGate = {
          resolve,
          heldSocket: null,
          openedAt: 0,
          connectionId: 0,
          settled: false
        }
      })
    },
    releasePreAuthGate(): void {
      if (!preAuthGate || preAuthGate.settled) {
        return
      }
      const gate = preAuthGate
      gate.heldSocket?.destroy()
      settleGate(gate, false)
    },
    getStats() {
      return {
        upstreamBytes,
        maxUpstreamWaitMs: Math.round(maxUpstreamWaitMs),
        totalConnections,
        activeConnections
      }
    },
    async close(): Promise<void> {
      if (preAuthGate && !preAuthGate.settled) {
        preAuthGate.heldSocket?.destroy()
        settleGate(preAuthGate, false)
      }
      if (upstream.timer) {
        clearTimeout(upstream.timer)
      }
      if (downstream.timer) {
        clearTimeout(downstream.timer)
      }
      for (const timer of backpressureTimers) {
        clearTimeout(timer)
      }
      backpressureTimers.clear()
      for (const socket of sockets) {
        socket.destroy()
      }
      sockets.clear()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}
