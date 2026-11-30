import { BackendRequestSchema } from './backend-service-contract'
import { RuntimeRpcEnvelopeSchema } from '../remote-runtime/rpc/runtime-rpc-envelope'

export type BackendPort = {
  postMessage(message: unknown): void
  onMessage(listener: (message: unknown) => void): () => void
  onClose(listener: () => void): () => void
  close(): void
}

export type BackendChannelLimits = {
  /** Concurrency limit for channels not listed in `channels`. Defaults to 32. */
  defaultLimit?: number
  /** Isolated per-channel concurrency limits, keyed by channel name. */
  channels?: Readonly<Record<string, number>>
  /** Maps an RPC method name to its channel name. Defaults to the prefix before `:` or `.`. */
  resolveChannel?: (method: string) => string
}

export type BackendPortRpcOptions = {
  limits?: BackendChannelLimits
  /**
   * Fires `onStall` if no peer message arrives for this long while an RPC or stream is in flight.
   * No timer is armed when idle.
   */
  stallTimeoutMs?: number
  onStall?: () => void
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

/** Default request credits per unconfigured bucket; configured channels get isolated pools. */
const DEFAULT_MAX_REQUESTS = 32
const DEFAULT_CHANNEL_BUCKET = ''

export function defaultBackendRpcChannel(method: string): string {
  const separator = method.search(/[:.]/)
  return separator === -1 ? method : method.slice(0, separator)
}

function validateLimit(limit: number, label: string): number {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`BackendPortRpc ${label} limit must be a positive integer.`)
  }
  return limit
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    const candidate = timer as { unref?: () => void }
    candidate.unref?.()
  }
}

/** Responses retain a credit until consumed, bounding a slow document's native port queue. */
export class BackendPortRpc {
  private readonly pending = new Map<string, Pending>()
  private readonly pendingByBucket = new Map<string, number>()
  private readonly admitted = new Map<string, Admitted>()
  private readonly admittedByBucket = new Map<string, number>()
  private readonly lifetime = new AbortController()
  private readonly defaultLimit: number
  private readonly channelLimits = new Map<string, number>()
  private readonly resolveChannel: (method: string) => string
  private readonly stallTimeoutMs: number | undefined
  private readonly onStall: (() => void) | undefined
  private stallTimer: ReturnType<typeof setTimeout> | undefined
  private activeStreams = 0
  private nextId = 1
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
    const limits = options?.limits
    this.defaultLimit =
      limits?.defaultLimit !== undefined
        ? validateLimit(limits.defaultLimit, 'default')
        : DEFAULT_MAX_REQUESTS
    this.resolveChannel = limits?.resolveChannel ?? defaultBackendRpcChannel
    if (limits?.channels) {
      for (const [channel, limit] of Object.entries(limits.channels)) {
        if (channel.length === 0) {
          throw new RangeError('BackendPortRpc channel name must be non-empty.')
        }
        this.channelLimits.set(channel, validateLimit(limit, `channel "${channel}"`))
      }
    }
    if (options?.stallTimeoutMs !== undefined) {
      if (!Number.isFinite(options.stallTimeoutMs) || options.stallTimeoutMs <= 0) {
        throw new RangeError('BackendPortRpc stallTimeoutMs must be a positive number.')
      }
      this.stallTimeoutMs = options.stallTimeoutMs
    }
    this.onStall = options?.onStall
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
    this.armStallTimer()
    let ended = false
    return () => {
      if (ended) {
        return
      }
      ended = true
      this.activeStreams = Math.max(0, this.activeStreams - 1)
      this.syncStallTimer()
    }
  }

  /** Resets the in-flight stall deadline when peer activity is observed outside RPC replies. */
  notePeerActivity(): void {
    if (!this.closed && this.hasInFlight()) {
      this.resetStallTimer()
    }
  }

  private bucketFor(method: string): { key: string; limit: number } {
    const channel = this.resolveChannel(method)
    const limit = this.channelLimits.get(channel)
    if (limit !== undefined) {
      return { key: channel, limit }
    }
    return { key: DEFAULT_CHANNEL_BUCKET, limit: this.defaultLimit }
  }

  private adjustBucket(counts: Map<string, number>, bucket: string, delta: 1 | -1): void {
    const next = (counts.get(bucket) ?? 0) + delta
    if (next <= 0) {
      counts.delete(bucket)
    } else {
      counts.set(bucket, next)
    }
  }

  private hasInFlight(): boolean {
    return this.pending.size > 0 || this.activeStreams > 0
  }

  private clearStallTimer(): void {
    if (this.stallTimer !== undefined) {
      clearTimeout(this.stallTimer)
      this.stallTimer = undefined
    }
  }

  private armStallTimer(): void {
    if (
      this.closed ||
      this.stallTimeoutMs === undefined ||
      this.stallTimer !== undefined ||
      !this.hasInFlight()
    ) {
      return
    }
    const timer = setTimeout(() => {
      if (this.stallTimer !== timer) {
        return
      }
      this.stallTimer = undefined
      if (!this.closed && this.hasInFlight()) {
        this.onStall?.()
      }
    }, this.stallTimeoutMs)
    unrefTimer(timer)
    this.stallTimer = timer
  }

  private resetStallTimer(): void {
    this.clearStallTimer()
    this.armStallTimer()
  }

  private syncStallTimer(): void {
    if (!this.hasInFlight()) {
      this.clearStallTimer()
    }
  }

  call(method: string, params?: unknown, signal?: AbortSignal): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new Error('Orca disconnected. Try again after it reconnects.'))
    }
    if (signal?.aborted) {
      return Promise.reject(cancelled())
    }
    const bucket = this.bucketFor(method)
    if ((this.pendingByBucket.get(bucket.key) ?? 0) >= bucket.limit) {
      return Promise.reject(
        new Error(
          bucket.key === DEFAULT_CHANNEL_BUCKET
            ? 'Too many usage requests. Try again when the current requests finish.'
            : `Too many ${bucket.key} requests. Try again when the current requests finish.`
        )
      )
    }
    const id = String(this.nextId++)
    return new Promise((resolve, reject) => {
      const call: Pending = { resolve, reject, bucket: bucket.key }
      this.pending.set(id, call)
      this.adjustBucket(this.pendingByBucket, bucket.key, 1)
      this.armStallTimer()
      try {
        const request = { id, method, params }
        this.port.postMessage(request)
      } catch (error) {
        this.pending.delete(id)
        this.adjustBucket(this.pendingByBucket, bucket.key, -1)
        this.syncStallTimer()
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

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.clearStallTimer()
    this.activeStreams = 0
    this.lifetime.abort()
    for (const detach of this.detach) {
      detach()
    }
    this.port.close()
    for (const call of this.pending.values()) {
      call.release?.()
      call.reject(new Error('Orca disconnected. Try again after it reconnects.'))
    }
    this.pending.clear()
    this.pendingByBucket.clear()
    for (const entry of this.admitted.values()) {
      if (entry.state !== true) {
        entry.state.abort()
      }
    }
    this.admitted.clear()
    this.admittedByBucket.clear()
    this.onDisconnect()
  }

  private async receive(message: unknown): Promise<void> {
    if (this.closed) {
      return
    }
    if (this.hasInFlight()) {
      this.resetStallTimer()
    }
    if (
      message &&
      typeof message === 'object' &&
      'ack' in message &&
      typeof message.ack === 'string'
    ) {
      const entry = this.admitted.get(message.ack)
      if (entry?.state !== true) {
        this.close()
        return
      }
      this.admitted.delete(message.ack)
      this.adjustBucket(this.admittedByBucket, entry.bucket, -1)
      return
    }
    if (
      message &&
      typeof message === 'object' &&
      'cancel' in message &&
      typeof message.cancel === 'string'
    ) {
      const entry = this.admitted.get(message.cancel)
      if (entry && entry.state !== true) {
        entry.state.abort()
      }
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
      this.adjustBucket(this.pendingByBucket, call.bucket, -1)
      call.release?.()
      this.syncStallTimer()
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
    const bucket = this.bucketFor(parsed.data.method)
    if ((this.admittedByBucket.get(bucket.key) ?? 0) >= bucket.limit) {
      this.close()
      return
    }
    const request = parsed.data
    const cancel = new AbortController()
    this.admitted.set(request.id, { bucket: bucket.key, state: cancel })
    this.adjustBucket(this.admittedByBucket, bucket.key, 1)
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
        this.admitted.set(request.id, { bucket: bucket.key, state: true })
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
