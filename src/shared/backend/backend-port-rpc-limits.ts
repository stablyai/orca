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

const DEFAULT_MAX_REQUESTS = 32
export const DEFAULT_CHANNEL_BUCKET = ''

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

/** Per-channel concurrency pools so one saturated channel can never starve another. */
export class BackendRpcChannelBudget {
  private readonly defaultLimit: number
  private readonly channelLimits = new Map<string, number>()
  private readonly resolveChannel: (method: string) => string
  private readonly counts = new Map<string, number>()

  constructor(limits?: BackendChannelLimits) {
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
  }

  bucketFor(method: string): { key: string; limit: number } {
    const channel = this.resolveChannel(method)
    const limit = this.channelLimits.get(channel)
    return limit !== undefined
      ? { key: channel, limit }
      : { key: DEFAULT_CHANNEL_BUCKET, limit: this.defaultLimit }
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

/** One-shot in-flight stall detector: arms only when work is active, zero timers when idle. */
export class BackendRpcStallWatch {
  private readonly timeoutMs: number | undefined
  private readonly onStall: (() => void) | undefined
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(timeoutMs?: number, onStall?: () => void) {
    if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
      throw new RangeError('BackendPortRpc stallTimeoutMs must be a positive number.')
    }
    this.timeoutMs = timeoutMs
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
      if (isInFlight()) {
        this.onStall?.()
      }
    }, this.timeoutMs)
    unrefTimer(timer)
    this.timer = timer
  }

  reset(isInFlight: () => boolean): void {
    this.clear()
    this.arm(isInFlight)
  }

  sync(isInFlight: () => boolean): void {
    if (!isInFlight()) {
      this.clear()
    }
  }

  clear(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }
}
