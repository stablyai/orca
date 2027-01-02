import { abortSignalReason } from '../../concurrency/abort-signal-reason'
import {
  isLongWaitRuntimeMethod,
  isBackgroundRuntimeMethod,
  isBotItemShowRuntimeMethod,
  isTerminalAttachRuntimeMethod,
  limitedRead,
  type LimitedRead,
  RuntimeReadBudget,
  isBulkReadRuntimeMethod
} from './runtime-rpc-read-lanes'
import { REMOTE_RUNTIME_MAX_PREPARED_RPC_BYTES } from '../remote-runtime-memory-limits'

const DEFAULT_REMOTE_RUNTIME_CALL_CONCURRENCY = 8
const SHARED_CONTROL_CALL_CONCURRENCY = 32
const DEFAULT_REMOTE_RUNTIME_BACKGROUND_CALL_CONCURRENCY = 2
const REMOTE_RUNTIME_BULK_READ_CONCURRENCY = 2
const REMOTE_RUNTIME_CHAT_IMAGE_CONCURRENCY = 4
export const REMOTE_RUNTIME_BULK_WRITE_CONCURRENCY = 4
const RUNTIME_RPC_MAX_QUEUED_CALLS_PER_SELECTOR = 256
const RUNTIME_RPC_MAX_QUEUED_CALLS_TOTAL = 2_048
export const RUNTIME_RPC_QUEUE_OVERLOAD_CODE = 'runtime_rpc_queue_overloaded'

export class RuntimeRpcCallQueueOverloadError extends Error {
  readonly code = RUNTIME_RPC_QUEUE_OVERLOAD_CODE

  constructor(readonly scope: 'selector' | 'global' | 'memory') {
    super('Remote runtime call queue is full; retry after current calls finish.')
    this.name = 'RuntimeRpcCallQueueOverloadError'
  }
}

type QueuedRuntimeCall<T> = {
  read: LimitedRead
  background: boolean
  retainedBytes: number
  run: () => Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
  started: boolean
  signal?: AbortSignal
  onAbort?: () => void
}

type RuntimeCallQueue = {
  concurrency: number
  active: number
  reads: RuntimeReadBudget
  backgroundActive: number
  foreground: (QueuedRuntimeCall<unknown> | undefined)[]
  foregroundHead: number
  background: (QueuedRuntimeCall<unknown> | undefined)[]
  backgroundHead: number
}

export function isTimedPRRead(method: string, params: unknown): boolean {
  return (
    method === 'github.prForBranch' &&
    typeof params === 'object' &&
    params !== null &&
    'reason' in params &&
    params.reason === 'swr' &&
    !('userRefresh' in params && params.userRefresh === true)
  )
}

/** Files' read of one open inner repo; a Source Control read of a submodule is not one. */
export function isInnerRepoStatusRead(
  method: string,
  params: unknown
): params is { uncommittedOnly: true; admissionTier?: unknown } {
  return (
    method === 'git.submoduleStatus' &&
    typeof params === 'object' &&
    params !== null &&
    'uncommittedOnly' in params &&
    params.uncommittedOnly === true
  )
}

/** One-reply reads that hold a place in the queue until answered, each on a connection of its own. */
export function isQueuedSubscriptionRead(method: string, params: unknown): boolean {
  return isTimedPRRead(method, params) || isInnerRepoStatusRead(method, params)
}

// A streamed page's frame acks pace its frames: slow calls must not hold them and starve the stream.
function isStreamControlRuntimeMethod(method: string): boolean {
  return method === 'browser.screencast.ack'
}

export class RuntimeRpcCallQueuePool {
  private readonly queues = new Map<string, RuntimeCallQueue>()
  private queuedCallCount = 0
  private retainedCallBytes = 0

  constructor(
    private readonly concurrency = DEFAULT_REMOTE_RUNTIME_CALL_CONCURRENCY,
    private readonly backgroundConcurrency = DEFAULT_REMOTE_RUNTIME_BACKGROUND_CALL_CONCURRENCY,
    private readonly maxQueuedPerSelector = RUNTIME_RPC_MAX_QUEUED_CALLS_PER_SELECTOR,
    private readonly maxQueuedTotal = RUNTIME_RPC_MAX_QUEUED_CALLS_TOTAL,
    private readonly maxRetainedBytes = REMOTE_RUNTIME_MAX_PREPARED_RPC_BYTES
  ) {}

  enqueue<T>(
    selector: string,
    method: string,
    run: () => Promise<T>,
    retainedBytes = 0,
    signal?: AbortSignal,
    params?: unknown,
    { chatImage, sharedControl }: { chatImage?: boolean; sharedControl?: boolean } = {}
  ): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(abortSignalReason(signal))
    }
    // Same concurrency bound, counted apart from the selector's other calls; global caps still apply.
    const bulkRead = isBulkReadRuntimeMethod(method)
    // Stalled chat pictures must not hold back a download, a media range or a file.
    const bulkReads = chatImage
      ? REMOTE_RUNTIME_CHAT_IMAGE_CONCURRENCY
      : REMOTE_RUNTIME_BULK_READ_CONCURRENCY
    // Chunked uploads are bulk traffic: cap in-flight writes and keep foreground RPC slots free.
    const bulkWrite = method === 'agentSessionAttachment.uploadAppend'
    const timedPR = isTimedPRRead(method, params)
    const innerRepo = isInnerRepoStatusRead(method, params)
    const timedKey = `${selector}\u0000timed-pr`
    const queueKey = isLongWaitRuntimeMethod(method)
      ? `${selector}\u0000long-wait`
      : isStreamControlRuntimeMethod(method)
        ? `${selector}\u0000stream-control`
        : isTerminalAttachRuntimeMethod(method)
          ? `${selector}\u0000terminal-attach`
          : isBotItemShowRuntimeMethod(method)
            ? `${selector}\u0000bot-item-show`
            : bulkRead
              ? `${selector}\u0000${chatImage ? 'chat-image' : 'bulk-read'}`
              : bulkWrite
                ? `${selector}\u0000bulk-write`
                : timedPR
                  ? timedKey
                  : innerRepo
                    ? `${selector}\u0000inner-repo-status`
                    : selector
    const read = limitedRead(method)
    const background = innerRepo
      ? params.admissionTier === 'background'
      : !timedPR && isBackgroundRuntimeMethod(method)
    const current = this.queues.get(queueKey)
    const concurrency =
      queueKey === selector && sharedControl ? SHARED_CONTROL_CALL_CONCURRENCY : this.concurrency
    if (current && queueKey === selector && sharedControl !== undefined) {
      current.concurrency = concurrency
    }
    // Capped reads can fill the backlog while leaving slots free. A call that starts immediately
    // needs no waiting slot, but still counts toward the retained byte limit.
    const immediate =
      (current?.active ?? 0) < (current?.concurrency ?? concurrency) &&
      (!background || (current?.backgroundActive ?? 0) < this.backgroundConcurrency) &&
      (!current || current.reads.allows(read))
    if (!immediate && this.queuedCallCount >= this.maxQueuedTotal) {
      return Promise.reject(new RuntimeRpcCallQueueOverloadError('global'))
    }
    const pending = (key: string): number => {
      const queue = this.queues.get(key)
      return queue ? this.queuedCount(queue) : 0
    }
    const queued =
      queueKey === selector || timedPR ? pending(selector) + pending(timedKey) : pending(queueKey)
    if (!immediate && queued >= this.maxQueuedPerSelector) {
      return Promise.reject(new RuntimeRpcCallQueueOverloadError('selector'))
    }
    if (
      !Number.isSafeInteger(retainedBytes) ||
      retainedBytes < 0 ||
      this.retainedCallBytes + retainedBytes > this.maxRetainedBytes
    ) {
      return Promise.reject(new RuntimeRpcCallQueueOverloadError('memory'))
    }

    const queue = this.getQueue(
      queueKey,
      timedPR || innerRepo
        ? Math.min(this.concurrency, 2)
        : bulkRead
          ? Math.min(this.concurrency, bulkReads)
          : bulkWrite
            ? Math.min(this.concurrency, REMOTE_RUNTIME_BULK_WRITE_CONCURRENCY)
            : concurrency
    )
    return new Promise<T>((resolve, reject) => {
      const call: QueuedRuntimeCall<T> = {
        read,
        background,
        retainedBytes,
        run,
        resolve,
        reject,
        started: false,
        signal
      }
      const targetQueue = call.background ? queue.background : queue.foreground
      targetQueue.push(call as QueuedRuntimeCall<unknown>)
      this.queuedCallCount += 1
      this.retainedCallBytes += retainedBytes
      if (signal) {
        call.onAbort = () => this.cancelQueuedCall(queueKey, queue, call)
        signal.addEventListener('abort', call.onAbort, { once: true })
      }
      this.pump(queueKey, queue)
    })
  }

  private getQueue(selector: string, concurrency: number): RuntimeCallQueue {
    let queue = this.queues.get(selector)
    if (!queue) {
      queue = {
        concurrency,
        active: 0,
        reads: new RuntimeReadBudget(this.concurrency),
        backgroundActive: 0,
        foreground: [],
        foregroundHead: 0,
        background: [],
        backgroundHead: 0
      }
      this.queues.set(selector, queue)
    }
    return queue
  }

  private pump(selector: string, queue: RuntimeCallQueue): void {
    while (queue.active < queue.concurrency) {
      let call = this.takeForeground(queue)
      if (!call && queue.backgroundActive < this.backgroundConcurrency) {
        call = this.takeBackground(queue)
      }
      if (!call) {
        break
      }

      call.started = true
      if (call.signal && call.onAbort) {
        call.signal.removeEventListener('abort', call.onAbort)
      }

      queue.active += 1
      queue.reads.count(call.read, 1)
      if (call.background) {
        queue.backgroundActive += 1
      }
      // Decorative status refreshes must not stampede capacity shared with streams and workspace actions.
      let runPromise: Promise<unknown>
      try {
        runPromise = call.run()
      } catch (error) {
        // Start queued work immediately but route synchronous validation failures through cleanup.
        runPromise = Promise.reject(error)
      }
      const release = () => {
        this.retainedCallBytes = Math.max(0, this.retainedCallBytes - call.retainedBytes)
        queue.active = Math.max(0, queue.active - 1)
        queue.reads.count(call.read, -1)
        if (call.background) {
          queue.backgroundActive = Math.max(0, queue.backgroundActive - 1)
        }
        if (queue.active === 0 && this.isEmpty(queue)) {
          this.queues.delete(selector)
          return
        }
        this.pump(selector, queue)
      }
      void runPromise.finally(release).then(call.resolve, call.reject)
    }
  }

  private cancelQueuedCall<T>(
    selector: string,
    queue: RuntimeCallQueue,
    call: QueuedRuntimeCall<T>
  ): void {
    if (call.started || !call.signal) {
      return
    }
    const targetQueue = call.background ? queue.background : queue.foreground
    const head = call.background ? queue.backgroundHead : queue.foregroundHead
    const index = targetQueue.indexOf(call as QueuedRuntimeCall<unknown>, head)
    if (index === -1) {
      return
    }
    targetQueue.splice(index, 1)
    this.queuedCallCount = Math.max(0, this.queuedCallCount - 1)
    this.retainedCallBytes = Math.max(0, this.retainedCallBytes - call.retainedBytes)
    call.reject(abortSignalReason(call.signal))
    if (queue.active === 0 && this.isEmpty(queue)) {
      this.queues.delete(selector)
      return
    }
    this.pump(selector, queue)
  }

  private takeForeground(queue: RuntimeCallQueue): QueuedRuntimeCall<unknown> | undefined {
    let index = queue.foregroundHead
    while (!queue.reads.allows(queue.foreground[index]?.read)) {
      index += 1
    }
    if (index === queue.foreground.length) {
      return undefined
    }
    this.queuedCallCount -= 1
    if (index !== queue.foregroundHead) {
      return queue.foreground.splice(index, 1)[0]
    }
    const call = queue.foreground[queue.foregroundHead]
    queue.foreground[queue.foregroundHead] = undefined
    queue.foregroundHead += 1
    this.compactForeground(queue)
    return call
  }

  private takeBackground(queue: RuntimeCallQueue): QueuedRuntimeCall<unknown> | undefined {
    if (queue.backgroundHead >= queue.background.length) {
      return undefined
    }
    const call = queue.background[queue.backgroundHead]
    queue.background[queue.backgroundHead] = undefined
    queue.backgroundHead += 1
    this.queuedCallCount = Math.max(0, this.queuedCallCount - 1)
    this.compactBackground(queue)
    return call
  }

  private compactForeground(queue: RuntimeCallQueue): void {
    if (queue.foregroundHead <= 32 || queue.foregroundHead * 2 < queue.foreground.length) {
      return
    }
    // Head indexes avoid repeated shifts; compaction bounds the consumed prefix.
    queue.foreground.splice(0, queue.foregroundHead)
    queue.foregroundHead = 0
  }

  private compactBackground(queue: RuntimeCallQueue): void {
    if (queue.backgroundHead <= 32 || queue.backgroundHead * 2 < queue.background.length) {
      return
    }
    queue.background.splice(0, queue.backgroundHead)
    queue.backgroundHead = 0
  }

  private isEmpty(queue: RuntimeCallQueue): boolean {
    return (
      queue.foregroundHead >= queue.foreground.length &&
      queue.backgroundHead >= queue.background.length
    )
  }

  private queuedCount(queue: RuntimeCallQueue): number {
    return (
      queue.foreground.length -
      queue.foregroundHead +
      queue.background.length -
      queue.backgroundHead
    )
  }
}
