// Loopback TCP proxy with a shared per-direction FIFO bandwidth/RTT shaper and a pre-auth dial gate.
import net, { type AddressInfo, type Socket } from 'node:net'
import { once } from 'node:events'

export type PreAuthGateObservation = {
  connectionId: number
  heldMs: number
  timedOutByClient: boolean
}

type DirectionFifo = {
  nextAt: number
  queue: { dueAt: number; deliver: () => void }[]
  timer: ReturnType<typeof setTimeout> | null
}

export type ShapedTcpProxy = {
  readonly port: number
  setShaping: (enabled: boolean) => void
  armPreAuthGate: () => Promise<PreAuthGateObservation>
  releasePreAuthGate: () => void
  getStats: () => { upstreamBytes: number; maxUpstreamWaitMs: number }
  close: () => Promise<void>
}

export async function startShapedTcpProxy(options: {
  targetPort: number
  bytesPerSecond?: number
  oneWayLatencyMs?: number
}): Promise<ShapedTcpProxy> {
  const { targetPort, bytesPerSecond = 350_000, oneWayLatencyMs = 110 } = options
  const sockets = new Set<Socket>()
  const bpTimers = new Set<ReturnType<typeof setTimeout>>()
  const upstream: DirectionFifo = { nextAt: 0, queue: [], timer: null }
  const downstream: DirectionFifo = { nextAt: 0, queue: [], timer: null }
  let shaping = false
  let upstreamBytes = 0
  let maxUpstreamWaitMs = 0
  let totalConnections = 0
  let preAuthGate: {
    resolve: (obs: PreAuthGateObservation) => void
    heldSocket: Socket | null
    openedAt: number
    connectionId: number
    settled: boolean
  } | null = null

  const track = (s: Socket): Socket => {
    sockets.add(s)
    s.setNoDelay(true)
    s.on('error', () => s.destroy())
    s.once('close', () => sockets.delete(s))
    return s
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

  function enqueue(fifo: DirectionFifo, bytes: number, isUp: boolean, deliver: () => void): number {
    if (!shaping) {
      deliver()
      return 0
    }
    const now = Date.now()
    const waitMs = Math.max(0, fifo.nextAt - now)
    fifo.nextAt = Math.max(fifo.nextAt, now) + (bytes / bytesPerSecond) * 1000
    if (isUp) {
      upstreamBytes += bytes
      maxUpstreamWaitMs = Math.max(maxUpstreamWaitMs, waitMs)
    }
    fifo.queue.push({ dueAt: fifo.nextAt + oneWayLatencyMs, deliver })
    if (fifo.queue.length === 1 && fifo.timer === null) {
      drainFifo(fifo)
    }
    return fifo.nextAt - now
  }

  function bridgeSocket(client: Socket): void {
    const backend = track(net.connect(targetPort, '127.0.0.1'))
    client.on('data', (chunk: Buffer) => {
      const copy = Buffer.from(chunk)
      const depthMs = enqueue(
        upstream,
        copy.length,
        true,
        () => !backend.destroyed && backend.write(copy)
      )
      if (shaping && copy.length >= 16_384 && upstreamBytes >= 2_000_000 && depthMs > 330) {
        client.pause()
        const t = setTimeout(
          () => {
            bpTimers.delete(t)
            if (!client.destroyed) {
              client.resume()
            }
          },
          Math.max(1, Math.ceil(depthMs - 330))
        )
        bpTimers.add(t)
      }
    })
    backend.on('data', (chunk: Buffer) => {
      const copy = Buffer.from(chunk)
      enqueue(downstream, copy.length, false, () => !client.destroyed && client.write(copy))
    })
    client.once('end', () => enqueue(upstream, 0, true, () => !backend.destroyed && backend.end()))
    backend.once('end', () =>
      enqueue(downstream, 0, false, () => !client.destroyed && client.end())
    )
    client.once('close', () => !backend.destroyed && backend.destroy())
    backend.once('close', () => !client.destroyed && client.destroy())
  }

  function settleGate(gate: NonNullable<typeof preAuthGate>, timedOutByClient: boolean): void {
    if (gate.settled) {
      return
    }
    gate.settled = true
    if (preAuthGate === gate) {
      preAuthGate = null
    }
    gate.resolve({
      connectionId: gate.connectionId,
      heldMs: gate.openedAt > 0 ? Date.now() - gate.openedAt : 0,
      timedOutByClient
    })
  }

  const clearGate = (): void => {
    if (preAuthGate && !preAuthGate.settled) {
      preAuthGate.heldSocket?.destroy()
      settleGate(preAuthGate, false)
    }
  }

  const server = net.createServer((client) => {
    track(client)
    const connectionId = ++totalConnections
    if (preAuthGate && !preAuthGate.heldSocket && !preAuthGate.settled) {
      const gate = preAuthGate
      gate.heldSocket = client
      gate.connectionId = connectionId
      gate.openedAt = Date.now()
      // Forward HTTP 101 WebSocket upgrade so ws's 12s handshake completes, then hold E2EE frames so the 15s dial timer fires.
      const backend = track(net.connect(targetPort, '127.0.0.1'))
      let upgraded = false
      let respBuf = Buffer.alloc(0)
      client.on('data', (chunk: Buffer) => !upgraded && !backend.destroyed && backend.write(chunk))
      backend.on('data', (chunk: Buffer) => {
        if (upgraded) {
          return
        }
        respBuf = Buffer.concat([respBuf, chunk])
        const end = respBuf.indexOf('\r\n\r\n')
        if (end !== -1) {
          upgraded = true
          if (!client.destroyed) {
            client.write(respBuf.subarray(0, end + 4))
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
    setShaping: (enabled) => {
      shaping = enabled
      if (!enabled) {
        upstream.nextAt = 0
        downstream.nextAt = 0
      }
    },
    armPreAuthGate: () => {
      clearGate()
      return new Promise((resolve) => {
        preAuthGate = { resolve, heldSocket: null, openedAt: 0, connectionId: 0, settled: false }
      })
    },
    releasePreAuthGate: clearGate,
    getStats: () => ({ upstreamBytes, maxUpstreamWaitMs: Math.round(maxUpstreamWaitMs) }),
    async close() {
      clearGate()
      for (const t of [upstream.timer, downstream.timer, ...bpTimers]) {
        if (t) {
          clearTimeout(t)
        }
      }
      bpTimers.clear()
      sockets.forEach((s) => s.destroy())
      sockets.clear()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}
