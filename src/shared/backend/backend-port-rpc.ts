import { BackendRequestSchema } from './backend-service-contract'
import { RuntimeRpcEnvelopeSchema } from '../remote-runtime/rpc/runtime-rpc-envelope'
import { BackendPortRpcEvents, type BackendEventListener } from './backend-port-rpc-events'
import {
  BackendRpcChannelBudget,
  BackendRpcStallWatch,
  DEFAULT_CHANNEL_BUCKET,
  readRpcControlField,
  type BackendPortRpcOptions
} from './backend-port-rpc-limits'

export type { BackendEventListener } from './backend-port-rpc-events'

export {
  defaultBackendRpcChannel,
  type BackendChannelLimits,
  type BackendPortRpcOptions
} from './backend-port-rpc-limits'

export type BackendPort = {
  postMessage(message: unknown): void
  onMessage(listener: (message: unknown) => void): () => void
  onClose(listener: () => void): () => void
  close(): void
}

type Pending = {
  resolve(value: unknown): void
  reject(error: Error): void
  bucket: string
  settled?: true
  release?: () => void
}

type Admitted = {
  bucket: string
  // Holds its cancel controller while running, then `true` until its reply is acked.
  state: AbortController | true
}

const disconnected = (): Error =>
  Object.assign(new Error('Orca disconnected. Try again after it reconnects.'), {
    code: 'backend_unavailable'
  })

/** Responses retain a credit until consumed, bounding a slow document's native port queue. */
export class BackendPortRpc {
  private readonly pending = new Map<string, Pending>()
  private readonly pendingBudget: BackendRpcChannelBudget
  private readonly admitted = new Map<string, Admitted>()
  private readonly admittedBudget: BackendRpcChannelBudget
  private readonly stallWatch: BackendRpcStallWatch
  private readonly events: BackendPortRpcEvents
  private readonly lifetime = new AbortController()
  private activeStreams = 0
  private nextId = 1
  private nextPingId = 1
  private closed = false
  private readonly detach: (() => void)[]

  constructor(
    private readonly port: BackendPort,
    private readonly incarnation: string,
    private readonly invoke: (
      method: string,
      params: unknown,
      signal: AbortSignal
    ) => Promise<unknown>,
    private readonly onDisconnect: () => void = () => {},
    /** A reply from any other backend incarnation means this port outlived its owner. */
    private readonly peerIncarnation?: string,
    options?: BackendPortRpcOptions
  ) {
    this.pendingBudget = new BackendRpcChannelBudget(options?.limits)
    this.admittedBudget = new BackendRpcChannelBudget(options?.limits)
    this.stallWatch = new BackendRpcStallWatch(
      options?.stallTimeoutMs,
      options?.probeTimeoutMs,
      () => this.port.postMessage({ ping: String(this.nextPingId++) }),
      options?.onStall
    )
    this.events = new BackendPortRpcEvents(
      () => this.closed,
      (message) => this.port.postMessage(message),
      (method, params) => this.call(method, params),
      () => this.close(),
      () => this.stallWatch.reset(this.isInFlight)
    )
    this.detach = [
      port.onMessage((message) => {
        void this.receive(message).catch(() => this.close())
      }),
      port.onClose(() => this.close())
    ]
  }

  /** Tracks an in-flight stream for responsive-time stall detection without adding idle polling. */
  beginStream(): () => void {
    if (this.closed) {
      return () => {}
    }
    this.activeStreams += 1
    this.stallWatch.arm(this.isInFlight)
    let ended = false
    return () => {
      if (ended) {
        return
      }
      ended = true
      this.activeStreams = Math.max(0, this.activeStreams - 1)
      this.stallWatch.sync(this.isInFlight)
    }
  }

  /** Resets the in-flight stall deadline when peer activity is observed outside RPC replies. */
  notePeerActivity(): void {
    if (!this.closed && this.isInFlight()) {
      this.stallWatch.reset(this.isInFlight)
    }
  }

  private readonly isInFlight = (): boolean =>
    !this.closed && (this.pending.size > 0 || this.activeStreams > 0)

  call(method: string, params?: unknown, signal?: AbortSignal): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(disconnected())
    }
    if (signal?.aborted) {
      return Promise.reject(cancelled())
    }
    const bucket = this.pendingBudget.tryAcquire(method)
    if (bucket === null) {
      const channel = this.pendingBudget.bucketFor(method).key
      return Promise.reject(
        new Error(
          channel === DEFAULT_CHANNEL_BUCKET
            ? 'Too many usage requests. Try again when the current requests finish.'
            : `Too many ${channel} requests. Try again when the current requests finish.`
        )
      )
    }
    const id = String(this.nextId++)
    return new Promise((resolve, reject) => {
      const call: Pending = { resolve, reject, bucket }
      this.pending.set(id, call)
      this.stallWatch.arm(this.isInFlight)
      try {
        this.port.postMessage({ id, method, params })
      } catch (error) {
        this.pending.delete(id)
        this.pendingBudget.release(bucket)
        this.stallWatch.sync(this.isInFlight)
        reject(error instanceof Error ? error : new Error(String(error)))
        return
      }
      if (!signal) {
        return
      }
      const abort = (): void => {
        if (this.pending.get(id) !== call || call.settled) {
          return
        }
        // The credit stays held until the peer's reply arrives and is acknowledged.
        call.settled = true
        reject(cancelled())
        try {
          this.port.postMessage({ cancel: id })
        } catch {
          this.close()
        }
      }
      // A long-lived signal must not retain every finished call.
      call.release = () => signal.removeEventListener('abort', abort)
      signal.addEventListener('abort', abort, { once: true })
    })
  }

  subscribe(
    channel: string,
    event: string,
    listener: BackendEventListener,
    params?: unknown
  ): Promise<() => void> {
    if (this.closed) {
      return Promise.reject(disconnected())
    }
    return this.events.subscribe(channel, event, listener, params)
  }

  unsubscribe(channel: string, event: string, listener: BackendEventListener): void {
    this.events.unsubscribe(channel, event, listener)
  }

  emitEvent(channel: string, event: string, data: unknown): void {
    this.events.emit(channel, event, data)
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.stallWatch.clear()
    this.activeStreams = 0
    this.events.clear()
    this.lifetime.abort()
    for (const detach of this.detach) {
      detach()
    }
    this.port.close()
    for (const call of this.pending.values()) {
      call.release?.()
      call.reject(disconnected())
    }
    this.pending.clear()
    this.pendingBudget.clear()
    for (const entry of this.admitted.values()) {
      if (entry.state !== true) {
        entry.state.abort()
      }
    }
    this.admitted.clear()
    this.admittedBudget.clear()
    this.onDisconnect()
  }

  private async receive(message: unknown): Promise<void> {
    if (this.closed) {
      return
    }
    const ping = readRpcControlField(message, 'ping')
    if (ping !== null) {
      try {
        this.port.postMessage({ pong: ping })
      } catch {
        this.close()
        return
      }
      this.stallWatch.reset(this.isInFlight)
      return
    }
    if (readRpcControlField(message, 'pong') !== null) {
      this.stallWatch.reset(this.isInFlight)
      return
    }
    const ack = readRpcControlField(message, 'ack')
    if (ack !== null) {
      const entry = this.admitted.get(ack)
      if (entry?.state !== true) {
        this.close()
        return
      }
      this.admitted.delete(ack)
      this.admittedBudget.release(entry.bucket)
      this.stallWatch.reset(this.isInFlight)
      return
    }
    const cancelId = readRpcControlField(message, 'cancel')
    if (cancelId !== null) {
      const entry = this.admitted.get(cancelId)
      if (entry && entry.state !== true) {
        entry.state.abort()
      }
      this.stallWatch.reset(this.isInFlight)
      return
    }
    if (this.events.tryReceive(message)) {
      return
    }
    const response = RuntimeRpcEnvelopeSchema.safeParse(message)
    if (response.success && !('_keepalive' in response.data)) {
      const reply = response.data
      const call = this.pending.get(reply.id)
      if (!call) {
        return
      }
      if (this.peerIncarnation !== undefined && reply._meta?.runtimeId !== this.peerIncarnation) {
        this.close()
        return
      }
      this.pending.delete(reply.id)
      this.pendingBudget.release(call.bucket)
      call.release?.()
      this.stallWatch.reset(this.isInFlight)
      this.port.postMessage({ ack: reply.id })
      if (call.settled) {
        return
      }
      if (reply.ok) {
        call.resolve(reply.result)
      } else {
        call.reject(Object.assign(new Error(reply.error.message), { code: reply.error.code }))
      }
      return
    }
    const parsed = BackendRequestSchema.safeParse(message)
    if (!parsed.success || this.admitted.has(parsed.data.id)) {
      this.close()
      return
    }
    const bucket = this.admittedBudget.tryAcquire(parsed.data.method)
    if (bucket === null) {
      this.close()
      return
    }
    this.stallWatch.reset(this.isInFlight)
    const request = parsed.data
    const cancel = new AbortController()
    this.admitted.set(request.id, { bucket, state: cancel })
    let reply
    try {
      reply = {
        id: request.id,
        ok: true,
        result: await this.invoke(
          request.method,
          request.params,
          AbortSignal.any([this.lifetime.signal, cancel.signal])
        ),
        _meta: { runtimeId: this.incarnation }
      }
    } catch (error) {
      reply = {
        id: request.id,
        ok: false,
        error: {
          code: 'runtime_error',
          message: error instanceof Error ? error.message : 'Usage operation failed. Try again.'
        },
        _meta: { runtimeId: this.incarnation }
      }
    }
    if (!this.closed) {
      try {
        this.admitted.set(request.id, { bucket, state: true })
        this.port.postMessage(reply)
      } catch {
        this.close()
      }
    }
  }
}

function cancelled(): Error {
  return Object.assign(new Error('The request was cancelled.'), { name: 'AbortError' })
}
