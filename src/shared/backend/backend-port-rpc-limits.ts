export type BackendChannelLimits = {
  /** Concurrency limit for channels not listed in `channels`. Defaults to 32. */
  defaultLimit?: number
  requestsPerSecond?: Readonly<Record<string, number>>
  /** Isolated per-channel concurrency limits, keyed by channel name. */
  channels?: Readonly<Record<string, number>>
  /** Maps an RPC method name to its channel name. Defaults to the prefix before `:` or `.`. */
  resolveChannel?: (method: string) => string
  /** Maximum calls allowed to wait per channel when at the concurrency limit. Absent means reject immediately. */
  maxWaiting?: number
  /** Channels that reject immediately even when `maxWaiting` is configured. */
  neverWait?: readonly string[]
}

/** Local to the caller. Share across related calls to wait for dispatch without waiting for replies. */
export type BackendRpcDispatch = {
  sent?: true
  waiting?: { count: number; promise: Promise<void>; resolve: () => void }
}

export type BackendPortRpcCallOptions = {
  dispatch?: BackendRpcDispatch
  transfer?: MessagePort
  idleExempt?: boolean
  /** Keep one replaceable window table behind the bounded control queue. */
  windowVisibility?: boolean
  /** Cancels the call only if it aborts while waiting to be sent; ignored once sent. */
  waitSignal?: AbortSignal
}

export type BackendPortRpcOptions = {
  limits?: BackendChannelLimits
  /**
   * Silence window while an RPC or stream is in flight before sending one liveness probe.
   * No timer or message is sent while idle.
   */
  stallTimeoutMs?: number
  /** Grace window to receive a probe reply (or any peer message) before firing `onStall`. Defaults to 5_000 ms. */
  probeTimeoutMs?: number
  onStall?: () => void
}

const DEFAULT_MAX_REQUESTS = 32
const DEFAULT_PROBE_TIMEOUT_MS = 5_000
export const DEFAULT_CHANNEL_BUCKET = ''

export function defaultBackendRpcChannel(method: string): string {
  const separator = method.search(/[:.]/)
  return separator === -1 ? method : method.slice(0, separator)
}

export function validateRpcLimit(limit: number, label: string): number {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`BackendPortRpc ${label} limit must be a positive integer.`)
  }
  return limit
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  const handle: unknown = timer
  if (
    typeof handle === 'object' &&
    handle !== null &&
    'unref' in handle &&
    typeof handle.unref === 'function'
  ) {
    handle.unref()
  }
}

export function readRpcControlField(message: unknown, field: string): string | null {
  if (!message || typeof message !== 'object') {
    return null
  }
  const value: unknown = Object.getOwnPropertyDescriptor(message, field)?.value
  return typeof value === 'string' ? value : null
}

type RpcControlMessage = { kind: 'ping' | 'pong' | 'ack' | 'cancel'; value: string }

export function readRpcControlMessage(message: unknown): RpcControlMessage | null {
  for (const kind of ['ping', 'pong', 'ack', 'cancel'] as const) {
    const value = readRpcControlField(message, kind)
    if (value !== null) {
      return { kind, value }
    }
  }
  return null
}

/** Per-channel concurrency pools so one saturated channel can never starve another. */
export class BackendRpcChannelBudget {
  private readonly defaultLimit: number
  private readonly channelLimits = new Map<string, number>()
  private readonly resolveChannel: (method: string) => string
  private readonly rates = new Map<string, { limit: number; start: number; used: number }>()
  private readonly counts = new Map<string, number>()

  constructor(limits?: BackendChannelLimits) {
    this.defaultLimit =
      limits?.defaultLimit !== undefined
        ? validateRpcLimit(limits.defaultLimit, 'default')
        : DEFAULT_MAX_REQUESTS
    this.resolveChannel = limits?.resolveChannel ?? defaultBackendRpcChannel
    if (limits?.channels) {
      for (const [channel, limit] of Object.entries(limits.channels)) {
        if (channel.length === 0) {
          throw new RangeError('BackendPortRpc channel name must be non-empty.')
        }
        const rate = limits.requestsPerSecond?.[channel]
        if (rate !== undefined) {
          this.rates.set(channel, { limit: validateRpcLimit(rate, channel), start: 0, used: 0 })
        }
        this.channelLimits.set(channel, validateRpcLimit(limit, `channel "${channel}"`))
      }
    }
  }

  bucketFor(method: string): { key: string; limit: number } {
    const channel = this.resolveChannel(method)
    const limit = this.channelLimits.get(channel)
    return limit !== undefined
      ? { key: channel, limit }
      : { key: DEFAULT_CHANNEL_BUCKET, limit: this.defaultLimit }
  }

  tryAcquireOutgoing(method: string): string | null {
    const bucket = this.tryAcquire(method)
    if (bucket !== null && !this.takeRateCredit(bucket)) {
      this.release(bucket)
      return null
    }
    return bucket
  }

  tryAcquire(method: string): string | null {
    const bucket = this.bucketFor(method)
    const active = this.counts.get(bucket.key) ?? 0
    if (active >= bucket.limit) {
      return null
    }
    this.counts.set(bucket.key, active + 1)
    return bucket.key
  }

  hasRateLimit(bucket: string): boolean {
    return this.rates.has(bucket)
  }

  takeRateCredit(bucket: string): boolean {
    const rate = this.rates.get(bucket)
    if (rate) {
      const now = performance.now()
      if (now - rate.start >= 1000) {
        rate.start = now
        rate.used = 0
      }
      if (rate.used >= rate.limit) {
        return false
      }
      rate.used++
    }
    return true
  }

  release(bucket: string): void {
    const next = (this.counts.get(bucket) ?? 0) - 1
    if (next <= 0) {
      this.counts.delete(bucket)
    } else {
      this.counts.set(bucket, next)
    }
  }

  clear(): void {
    this.counts.clear()
  }
}

/**
 * Two-phase in-flight stall detector: arms only when work is active (zero timers when idle).
 * After `timeoutMs` of silence, sends one lightweight probe so healthy long-running operations
 * stay alive while a wedged peer that fails to reply within `probeTimeoutMs` triggers `onStall`.
 */
export class BackendRpcStallWatch {
  private readonly timeoutMs: number | undefined
  private readonly probeTimeoutMs: number
  private readonly sendProbe: (() => void) | undefined
  private readonly onStall: (() => void) | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private probing = false

  constructor(
    timeoutMs?: number,
    probeTimeoutMs?: number,
    sendProbe?: () => void,
    onStall?: () => void
  ) {
    if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
      throw new RangeError('BackendPortRpc stallTimeoutMs must be a positive number.')
    }
    if (probeTimeoutMs !== undefined && (!Number.isFinite(probeTimeoutMs) || probeTimeoutMs <= 0)) {
      throw new RangeError('BackendPortRpc probeTimeoutMs must be a positive number.')
    }
    this.timeoutMs = timeoutMs
    this.probeTimeoutMs = probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
    this.sendProbe = sendProbe
    this.onStall = onStall
  }

  arm(isInFlight: () => boolean): void {
    if (this.timeoutMs === undefined || this.timer !== undefined || !isInFlight()) {
      return
    }
    const timer = setTimeout(() => {
      if (this.timer !== timer) {
        return
      }
      this.timer = undefined
      if (!isInFlight()) {
        return
      }
      this.probeNow(isInFlight)
    }, this.timeoutMs)
    unrefTimer(timer)
    this.timer = timer
  }

  probeNow(isActive: () => boolean): void {
    if (this.probing || !isActive()) {
      return
    }
    this.clear()
    if (!this.sendProbe) {
      this.onStall?.()
      return
    }
    try {
      this.sendProbe()
    } catch {
      this.onStall?.()
      return
    }
    this.probing = true
    const probeTimer = setTimeout(() => {
      if (this.timer === probeTimer) {
        this.timer = undefined
        this.probing = false
        if (isActive()) {
          this.onStall?.()
        }
      }
    }, this.probeTimeoutMs)
    unrefTimer(probeTimer)
    this.timer = probeTimer
  }

  reset(isInFlight: () => boolean): void {
    this.clear()
    this.arm(isInFlight)
  }

  sync(isInFlight: () => boolean): void {
    if (!this.probing && !isInFlight()) {
      this.clear()
    }
  }

  clear(): void {
    this.probing = false
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }
}
