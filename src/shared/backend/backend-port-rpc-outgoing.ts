import {
  BackendRpcChannelBudget,
  DEFAULT_CHANNEL_BUCKET,
  validateRpcLimit,
  type BackendChannelLimits,
  type BackendPortRpcCallOptions
} from './backend-port-rpc-limits'
import type { BackendParsedResponse, BackendPort } from './backend-port-rpc-validator'

type PendingCall = {
  resolve(value: unknown): void
  reject(error: Error): void
  bucket: string
  idleExempt?: true
  settled?: true
  release?: () => void
}

type WaitingCall = {
  transfer?: MessagePort
  method: string
  params: unknown
  bucket: string
  signal?: AbortSignal
  waitSignal?: AbortSignal
  idleExempt?: true
  resolve(value: unknown): void
  reject(error: Error): void
  dispatch?: BackendPortRpcCallOptions['dispatch']
  detachWait?: () => void
}

type WaitingQueue = {
  visibility?: WaitingCall
  items: Set<WaitingCall>
  iterator: IterableIterator<WaitingCall>
}

type OutgoingHooks = {
  isClosed(): boolean
  onClose(): void
  onTrackedAdded(): void
  onTrackedRemoved(): void
  onReplySettled(): void
}

const cancelled = (): Error =>
  Object.assign(new Error('The request was cancelled.'), { name: 'AbortError' })
const disconnected = (): Error => new Error('Orca disconnected. Try again after it reconnects.')
const tooManyRequests = (channel: string): Error =>
  new Error(
    channel === DEFAULT_CHANNEL_BUCKET
      ? 'Too many usage requests. Try again when the current requests finish.'
      : `Too many ${channel} requests. Try again when the current requests finish.`
  )

/** Outgoing RPC credits and arrival-order waiting sets per channel. */
export class BackendRpcOutgoing {
  private readonly pending = new Map<string, PendingCall>()
  private readonly budget: BackendRpcChannelBudget
  private readonly waiting = new Map<string, WaitingQueue>()
  private readonly fullWarned = new Set<string>()
  private readonly maxWaiting: number
  private readonly neverWait: ReadonlySet<string>
  private activeTracked = 0
  private totalWaiting = 0
  private nextId = 1

  constructor(
    private readonly port: BackendPort,
    limits: BackendChannelLimits | undefined,
    private readonly hooks: OutgoingHooks
  ) {
    this.budget = new BackendRpcChannelBudget(limits)
    this.maxWaiting =
      limits?.maxWaiting !== undefined ? validateRpcLimit(limits.maxWaiting, 'maxWaiting') : 0
    this.neverWait = new Set(limits?.neverWait ?? [])
  }

  get activeTrackedCalls(): number {
    return this.activeTracked
  }
  get pendingCount(): number {
    return this.pending.size
  }
  get waitingCount(): number {
    return this.totalWaiting
  }

  call(
    method: string,
    params?: unknown,
    signal?: AbortSignal,
    options?: BackendPortRpcCallOptions
  ): Promise<unknown> {
    if (this.hooks.isClosed()) {
      return Promise.reject(disconnected())
    }
    if (signal?.aborted || options?.waitSignal?.aborted) {
      return Promise.reject(cancelled())
    }
    const bucket =
      this.totalWaiting === 0
        ? this.budget.tryAcquireOutgoing(method)
        : this.tryAcquireIfNoWaiter(method)
    const idleExempt: true | undefined = options?.idleExempt === true ? true : undefined
    if (bucket !== null) {
      return new Promise((resolve, reject) => {
        const call = {
          bucket,
          method,
          params,
          signal,
          idleExempt,
          resolve,
          reject,
          transfer: options?.transfer,
          dispatch: options?.dispatch
        }
        if (!this.sendAcquired(call) && !this.hooks.isClosed()) {
          this.releaseOrDrain(bucket)
        }
      })
    }
    const channel = this.budget.bucketFor(method).key
    if (this.maxWaiting === 0 || this.neverWait.has(channel) || this.budget.hasRateLimit(channel)) {
      return Promise.reject(tooManyRequests(channel))
    }
    let queue = this.waiting.get(channel)
    if (options?.windowVisibility && queue?.visibility) {
      const previous = queue.visibility
      this.dequeueWaiter(queue, previous)
      this.cleanupWaiter(previous)
      previous.reject(cancelled())
      queue = this.waiting.get(channel)
    }
    if (!options?.windowVisibility && queue && queue.items.size >= this.maxWaiting) {
      if (!this.fullWarned.has(channel)) {
        this.fullWarned.add(channel)
        const label = channel === DEFAULT_CHANNEL_BUCKET ? 'default' : channel
        console.warn(
          `[backend-rpc] ${label} wait queue reached ${this.maxWaiting}; rejecting overflow requests.`
        )
      }
      return Promise.reject(tooManyRequests(channel))
    }
    return new Promise((resolve, reject) => {
      if (!queue) {
        const items = new Set<WaitingCall>()
        queue = { items, iterator: items.values() }
        this.waiting.set(channel, queue)
      }
      const entry: WaitingCall = {
        transfer: options?.transfer,
        method,
        params,
        bucket: channel,
        signal,
        waitSignal: options?.waitSignal,
        ...(idleExempt ? { idleExempt } : {}),
        resolve,
        reject
      }
      if (options?.windowVisibility) {
        queue.visibility = entry
      }
      const dispatch = options?.dispatch
      if (dispatch) {
        dispatch.waiting ??= { count: 0, ...Promise.withResolvers<void>() }
        dispatch.waiting.count++
        entry.dispatch = dispatch
      }
      queue.items.add(entry)
      this.totalWaiting += 1
      this.attachWaitAbort(entry)
    })
  }

  handleResponse(
    response: Exclude<BackendParsedResponse, { _keepalive: true }>,
    peerIncarnation: string | undefined
  ): void {
    const call = this.pending.get(response.id)
    if (!call) {
      return
    }
    if (peerIncarnation !== undefined && response._meta?.runtimeId !== peerIncarnation) {
      this.hooks.onClose()
      return
    }
    // Ack while still in pending so a throwing ack rejects this caller via close(), and before any waiter so the receiver frees its credit first.
    this.port.postMessage({ ack: response.id })
    if (this.hooks.isClosed()) {
      return
    }
    this.pending.delete(response.id)
    if (!call.idleExempt) {
      this.activeTracked = Math.max(0, this.activeTracked - 1)
    }
    call.release?.()
    this.releaseOrDrain(call.bucket)
    this.hooks.onReplySettled()
    if (!call.settled) {
      if (response.ok) {
        call.resolve(response.result)
      } else {
        call.reject(Object.assign(new Error(response.error.message), { code: response.error.code }))
      }
    }
  }

  close(): void {
    const error = disconnected()
    this.activeTracked = this.totalWaiting = 0
    for (const call of this.pending.values()) {
      call.release?.()
      if (!call.settled) {
        call.settled = true
        call.reject(error)
      }
    }
    this.pending.clear()
    for (const queue of this.waiting.values()) {
      for (const entry of queue.iterator) {
        this.cleanupWaiter(entry)
        entry.reject(error)
      }
      queue.items.clear()
    }
    this.waiting.clear()
    this.fullWarned.clear()
    this.budget.clear()
  }

  private tryAcquireIfNoWaiter(method: string): string | null {
    const { key } = this.budget.bucketFor(method)
    return this.waiting.has(key) ? null : this.budget.tryAcquireOutgoing(method)
  }

  private sendAcquired(req: Omit<WaitingCall, 'waitSignal' | 'detachWait'>): boolean {
    const id = String(this.nextId++)
    const { bucket, method, params, signal, idleExempt, resolve, reject } = req
    const call: PendingCall = { resolve, reject, bucket, ...(idleExempt ? { idleExempt } : {}) }
    this.pending.set(id, call)
    if (!idleExempt) {
      this.activeTracked += 1
      this.hooks.onTrackedAdded()
    }
    try {
      this.port.postMessage({ id, method, params }, req.transfer)
    } catch (error) {
      this.pending.delete(id)
      if (!idleExempt) {
        this.activeTracked = Math.max(0, this.activeTracked - 1)
        this.hooks.onTrackedRemoved()
      }
      reject(error instanceof Error ? error : new Error(String(error)))
      return false
    }
    if (req.dispatch) {
      req.dispatch.sent = true
    }
    if (signal) {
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
          this.hooks.onClose()
        }
      }
      if (signal.aborted) {
        abort()
      } else {
        call.release = () => signal.removeEventListener('abort', abort)
        signal.addEventListener('abort', abort, { once: true })
      }
    }
    return true
  }

  private releaseOrDrain(bucket: string): void {
    while (!this.hooks.isClosed()) {
      const queue = this.totalWaiting > 0 ? this.waiting.get(bucket) : undefined
      if (!queue) {
        this.budget.release(bucket)
        return
      }
      const next = queue.iterator.next().value
      if (!next) {
        this.waiting.delete(bucket)
        this.fullWarned.delete(bucket)
        this.budget.release(bucket)
        return
      }
      this.dequeueWaiter(queue, next)
      const {
        method,
        params,
        signal,
        waitSignal,
        idleExempt,
        resolve,
        reject,
        transfer,
        dispatch
      } = next
      const alreadyAborted = signal?.aborted === true || waitSignal?.aborted === true
      this.cleanupWaiter(next)
      if (alreadyAborted) {
        reject(cancelled())
        continue
      }
      if (
        this.sendAcquired({
          bucket,
          method,
          params,
          signal,
          idleExempt,
          resolve,
          reject,
          transfer,
          dispatch
        })
      ) {
        return
      }
    }
  }

  private dequeueWaiter(queue: WaitingQueue, entry: WaitingCall): boolean {
    if (!queue.items.delete(entry)) {
      return false
    }
    if (queue.visibility === entry) {
      queue.visibility = undefined
    }
    this.totalWaiting -= 1
    if (queue.items.size === 0) {
      this.waiting.delete(entry.bucket)
      this.fullWarned.delete(entry.bucket)
    }
    return true
  }

  private attachWaitAbort(entry: WaitingCall): void {
    const { signal, waitSignal } = entry
    if (!signal && !waitSignal) {
      return
    }
    const second = waitSignal && waitSignal !== signal ? waitSignal : undefined
    const onAbort = (): void => {
      const queue = this.waiting.get(entry.bucket)
      if (!queue || !this.dequeueWaiter(queue, entry)) {
        return
      }
      this.cleanupWaiter(entry)
      entry.reject(cancelled())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    second?.addEventListener('abort', onAbort, { once: true })
    entry.detachWait = () => {
      signal?.removeEventListener('abort', onAbort)
      second?.removeEventListener('abort', onAbort)
    }
  }

  private cleanupWaiter(entry: WaitingCall): void {
    const dispatch = entry.dispatch
    if (dispatch?.waiting && --dispatch.waiting.count === 0) {
      dispatch.waiting.resolve()
      dispatch.waiting = undefined
    }
    entry.detachWait?.()
    entry.detachWait = entry.params = entry.signal = entry.waitSignal = undefined
  }
}
