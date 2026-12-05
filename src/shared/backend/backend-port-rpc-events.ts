import { BackendEventFrameSchema } from './backend-service-contract'

export type BackendEventListener = (data: unknown, seq: number) => void

const eventKey = (channel: string, event: string): string => `${channel}\u0000${event}`

/** Manages explicit subscribe/unsubscribe, coalesced unacked emission, and seq dedup for BackendPortRpc. */
export class BackendPortRpcEvents {
  private readonly listeners = new Map<string, Set<BackendEventListener>>()
  private readonly subscribing = new Map<string, Promise<void>>()
  private readonly lastSeq = new Map<string, number>()
  private readonly pending = new Map<string, { channel: string; event: string; data: unknown }>()
  private readonly emitSeq = new Map<string, number>()
  private flushScheduled = false

  constructor(
    private readonly isClosed: () => boolean,
    private readonly post: (message: unknown) => void,
    private readonly call: (method: string, params?: unknown) => Promise<unknown>,
    private readonly onError: () => void,
    private readonly onActivity: () => void
  ) {}

  async subscribe(
    channel: string,
    event: string,
    listener: BackendEventListener,
    params?: unknown
  ): Promise<() => void> {
    const key = eventKey(channel, event)
    const set = this.listeners.get(key) ?? new Set<BackendEventListener>()
    const isFirst = set.size === 0
    this.listeners.set(key, set)
    set.add(listener)
    let pending = this.subscribing.get(key)
    if (isFirst && !pending) {
      const payload = params === undefined ? { event } : { event, params }
      pending = this.call(`${channel}.subscribe`, payload).then(() => undefined)
      this.subscribing.set(key, pending)
      void pending
        .finally(() => {
          if (this.subscribing.get(key) === pending) {
            this.subscribing.delete(key)
          }
        })
        .catch(() => {})
    }
    if (pending) {
      try {
        await pending
      } catch (error) {
        set.delete(listener)
        if (set.size === 0) {
          this.listeners.delete(key)
        }
        throw error
      }
    }
    let active = true
    return () => {
      if (active) {
        active = false
        this.unsubscribe(channel, event, listener)
      }
    }
  }

  unsubscribe(channel: string, event: string, listener: BackendEventListener): void {
    const key = eventKey(channel, event)
    const set = this.listeners.get(key)
    if (!set?.delete(listener) || set.size > 0) {
      return
    }
    this.listeners.delete(key)
    this.lastSeq.delete(key)
    if (!this.isClosed()) {
      void this.call(`${channel}.unsubscribe`, { event }).catch(() => {})
    }
  }

  emit(channel: string, event: string, data: unknown): void {
    if (this.isClosed()) {
      return
    }
    this.pending.set(eventKey(channel, event), { channel, event, data })
    if (this.flushScheduled) {
      return
    }
    this.flushScheduled = true
    queueMicrotask(() => {
      this.flushScheduled = false
      if (this.isClosed()) {
        this.pending.clear()
        return
      }
      for (const [key, entry] of this.pending.entries()) {
        this.pending.delete(key)
        const seq = (this.emitSeq.get(key) ?? 0) + 1
        this.emitSeq.set(key, seq)
        try {
          this.post({ event: entry.event, channel: entry.channel, seq, data: entry.data })
        } catch {
          this.onError()
          return
        }
      }
    })
  }

  tryReceive(message: unknown): boolean {
    if (
      !message ||
      typeof message !== 'object' ||
      !('event' in message) ||
      !('channel' in message)
    ) {
      return false
    }
    const parsed = BackendEventFrameSchema.safeParse(message)
    if (!parsed.success) {
      this.onError()
      return true
    }
    this.onActivity()
    const { channel, event, seq, data } = parsed.data
    const key = eventKey(channel, event)
    const set = this.listeners.get(key)
    if (!set?.size || seq <= (this.lastSeq.get(key) ?? -1)) {
      return true
    }
    this.lastSeq.set(key, seq)
    for (const listener of Array.from(set)) {
      try {
        listener(data, seq)
      } catch {
        // One subscriber error must not close the shared control port.
      }
    }
    return true
  }

  clear(): void {
    this.listeners.clear()
    this.subscribing.clear()
    this.lastSeq.clear()
    this.pending.clear()
    this.emitSeq.clear()
  }
}
