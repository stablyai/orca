// Bounded backpressure queue with a high-priority lane for text and binary frames; overflow closes to resync.
import {
  createWsOutboundPriorityLanes,
  type WsOutboundLaneEntry,
  type WsOutboundQueuePriority
} from './ws-outbound-priority-lanes'

export type { WsOutboundQueuePriority }

/** Failure reason and retained backlog before cleanup. */
export type WsOutboundOverflowEvidence = {
  cap: 'maxQueuedBytes' | 'maxQueuedFrames' | 'maxFrameBytes' | 'claimQueuedBytes' | 'sendFailed'
  queuedBytes: number
  queuedFrames: number
  maxQueuedBytes: number
  maxQueuedFrames: number
  maxFrameBytes: number
}

/** Sends frames below high priority in parts, and only while the link has room for more. */
type WsOutboundPacing<TFrame> = {
  /** How long until more may go without a flush; 0 while there is room now. */
  opensInMs: () => number
  partBytes: () => number
  /** The part to send now and what is left of the frame; `rest` is null with the last part. */
  takePart: (
    frame: TFrame,
    priority: Exclude<WsOutboundQueuePriority, 'high'>
  ) => { part: TFrame; rest: TFrame | null }
}

type WsOutboundBackpressureQueueOptions<TFrame> = {
  /** Send only while the wire is at or below the soft cap. */
  send: (frame: TFrame, priority: WsOutboundQueuePriority) => void
  /** Serialized byte length of a frame, for cap accounting. */
  byteLengthOf: (frame: TFrame) => number
  /** Current ws.bufferedAmount in bytes, as a frame of this priority finds it. */
  getBufferedAmount: (priority: WsOutboundQueuePriority) => number
  /** True when the socket can still accept sends (OPEN and keyed). */
  isWritable: () => boolean
  /** Optional process-wide native-buffer admission check. */
  canSend?: (frameBytes: number, alreadyRetained: boolean) => boolean
  /** Null while the peer can't read parts; frames then go whole. */
  pacing?: () => WsOutboundPacing<TFrame> | null
  /** Called once on limit/admission/send failure, after backlog cleanup; evidence retains pre-drop counts. Reconnect and replay an authoritative snapshot. */
  onOverflow: (evidence: WsOutboundOverflowEvidence) => void
  /** Park draining while bufferedAmount exceeds this threshold. */
  softCapBytes?: number
  /** Hard cap on bytes held in this queue before onOverflow fires. */
  maxQueuedBytes?: number
  /** Hard cap for one frame, including the direct-send fast path. */
  maxFrameBytes?: number
  /** Hard cap on frames so zero/tiny-frame floods cannot bypass the byte cap. */
  maxQueuedFrames?: number
  drainPollMs?: number
  /** Maximum frames handed to the native socket in one event-loop turn. */
  maxDrainFramesPerTurn?: number
  /** Process-wide admission for frames retained in this JavaScript queue. */
  claimQueuedBytes?: (bytes: number) => (() => void) | null
  /** Injectable scheduler for deterministic tests. */
  setTimer?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
}

export type WsOutboundEnqueueOptions = {
  /** High-priority control/interactive frames drain ahead of parked normal/bulk traffic. */
  priority?: WsOutboundQueuePriority
  /** Whose frame it is, where several share the queue: each gets its turn. */
  sender?: object
  /** Once, when a queued frame leaves the queue: just before it is sent, or dropped. */
  onReleased?: () => void
}

export type WsOutboundBackpressureQueue<TFrame> = {
  /** Queue-or-send a frame. Preserves FIFO order within each priority lane. */
  enqueue: (frame: TFrame, options?: WsOutboundEnqueueOptions) => boolean
  /** Queue-or-send a frame and allow its owner to cancel it before wire delivery. */
  enqueueCancelable: (frame: TFrame, options?: WsOutboundEnqueueOptions) => WsOutboundEnqueueResult
  /** True when nothing is parked ahead of a frame of this size and priority (normal by default) and the wire has room. */
  isIdle: (frameBytes: number, priority?: WsOutboundQueuePriority) => boolean
  /** Drain now rather than at the next poll, e.g. when pacing reopens. */
  flush: () => void
  /** Bytes currently held (not yet handed to the wire). */
  queuedBytes: () => number
  evidence: () => { queuedBytes: number; queuedFrames: number; storageSlots: number }
  /** Drop the backlog and stop the drain timer (call on close). */
  dispose: () => void
}

export type WsOutboundEnqueueResult = {
  accepted: boolean
  /** A synchronous send can throw after dispatch. */
  attempted?: true
  queued: boolean
  cancel: () => boolean
}

const DEFAULT_SOFT_CAP_BYTES = 8 * 1024 * 1024
// Allow transient build-log bursts while bounding retained memory to eight times the default soft cap.
export const WS_OUTBOUND_DEFAULT_MAX_QUEUED_BYTES = 64 * 1024 * 1024
const DEFAULT_MAX_QUEUED_FRAMES = 4_096
const DEFAULT_DRAIN_POLL_MS = 25
// Waiting bulk gets one part for this many of other traffic, so steady output can't stall a download for good.
const PARTS_PER_BULK_PART = 3

export function createWsOutboundBackpressureQueue<TFrame>(
  options: WsOutboundBackpressureQueueOptions<TFrame>
): WsOutboundBackpressureQueue<TFrame> {
  const softCapBytes = options.softCapBytes ?? DEFAULT_SOFT_CAP_BYTES
  const maxQueuedBytes = options.maxQueuedBytes ?? WS_OUTBOUND_DEFAULT_MAX_QUEUED_BYTES
  const maxFrameBytes = options.maxFrameBytes ?? maxQueuedBytes
  const maxQueuedFrames = options.maxQueuedFrames ?? DEFAULT_MAX_QUEUED_FRAMES
  const drainPollMs = options.drainPollMs ?? DEFAULT_DRAIN_POLL_MS
  const configuredDrainFramesPerTurn = options.maxDrainFramesPerTurn
  const maxDrainFramesPerTurn =
    typeof configuredDrainFramesPerTurn === 'number' &&
    Number.isSafeInteger(configuredDrainFramesPerTurn) &&
    configuredDrainFramesPerTurn > 0
      ? configuredDrainFramesPerTurn
      : Number.POSITIVE_INFINITY
  const setTimer = options.setTimer ?? ((cb, ms) => setTimeout(cb, ms))
  const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer))

  // Treat unknown/non-finite backpressure as clear so mocks/other transports cannot strand frames.
  const bufferedAmount = (priority: WsOutboundQueuePriority): number => {
    const value = options.getBufferedAmount(priority)
    return Number.isFinite(value) ? value : 0
  }

  const lanes = createWsOutboundPriorityLanes<TFrame>()
  let queued = 0
  let queuedFrames = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let timerAwaitsPacing = false
  let bytesSinceBulk = 0
  let overflowed = false
  let disposed = false

  const stopTimer = (): void => {
    if (timer !== null) {
      clearTimer(timer)
      timer = null
      timerAwaitsPacing = false
    }
  }

  const dropBacklog = (): void => {
    lanes.dropAll()
    queued = 0
    queuedFrames = 0
    stopTimer()
  }

  const failOverflow = (cap: WsOutboundOverflowEvidence['cap']): void => {
    if (disposed || overflowed) {
      return
    }
    overflowed = true
    // Snapshot before dropBacklog() zeroes the counters.
    const evidence: WsOutboundOverflowEvidence = {
      cap,
      queuedBytes: queued,
      queuedFrames,
      maxQueuedBytes,
      maxQueuedFrames,
      maxFrameBytes
    }
    dropBacklog()
    options.onOverflow(evidence)
  }

  const sendFrame = (frame: TFrame, priority: WsOutboundQueuePriority): boolean => {
    try {
      options.send(frame, priority)
      return true
    } catch {
      failOverflow('sendFailed')
      return false
    }
  }

  const releaseEntry = (entry: WsOutboundLaneEntry<TFrame>): boolean => {
    if (!entry.retained) {
      return false
    }
    entry.retained = false
    entry.frame = null
    queued -= entry.bytes
    queuedFrames -= 1
    entry.releaseQueuedBytes()
    return true
  }

  const cancelEntry = (entry: WsOutboundLaneEntry<TFrame>): boolean => {
    if (entry.partlySent || !releaseEntry(entry)) {
      return false
    }
    lanes.removeCanceled(entry)
    if (queuedFrames === 0) {
      lanes.resetAll()
      stopTimer()
    }
    return true
  }

  const armTimer = (delayMs: number, awaitsPacing = false): void => {
    timerAwaitsPacing = awaitsPacing
    timer = setTimer(drain, delayMs)
  }

  // A silent peer must not hit the caps sooner than it would unpaced, so past an eighth of them nothing waits.
  const backlogOutgrowsPacing = (): boolean =>
    queuedFrames > maxQueuedFrames / 8 || queued > maxQueuedBytes / 8

  const drain = (): void => {
    stopTimer()
    if (disposed || overflowed) {
      return
    }
    if (!options.isWritable()) {
      // Socket went away mid-park; let the transport's own close path clean up.
      dropBacklog()
      return
    }
    let drainedFrames = 0
    let pacingDelayMs = 0
    while (!disposed && !overflowed && queuedFrames > 0 && drainedFrames < maxDrainFramesPerTurn) {
      if (bufferedAmount(lanes.highCount() > 0 ? 'high' : 'normal') > softCapBytes) {
        break
      }
      const pacing = options.pacing?.()
      const bulkTurn = pacing && bytesSinceBulk >= PARTS_PER_BULK_PART * pacing.partBytes()
      const next = lanes.peekNext(Boolean(bulkTurn))
      if (!next || !(options.canSend?.(next.bytes, true) ?? true)) {
        break
      }
      let part: TFrame = next.frame!
      let rest: TFrame | null = null
      if (pacing && next.priority !== 'high') {
        pacingDelayMs = backlogOutgrowsPacing() ? 0 : pacing.opensInMs()
        if (pacingDelayMs > 0) {
          break
        }
        ;({ part, rest } = pacing.takePart(part, next.priority))
        bytesSinceBulk =
          next.priority === 'bulk' || lanes.bulkCount() === 0
            ? 0
            : bytesSinceBulk + options.byteLengthOf(part)
      }
      if (rest === null) {
        lanes.pop(next)
        releaseEntry(next)
      } else {
        // Keeps its place and its claim: the peer needs the rest before anything else in this lane.
        next.frame = rest
        next.partlySent = true
      }
      if (!sendFrame(part, next.priority)) {
        return
      }
      drainedFrames += 1
    }
    if (disposed || overflowed) {
      return
    }
    if (queuedFrames > 0) {
      const pollMs = drainedFrames >= maxDrainFramesPerTurn ? 0 : drainPollMs
      armTimer(Math.ceil(pacingDelayMs) || pollMs, pacingDelayMs > 0)
    } else {
      lanes.resetAll()
      stopTimer()
    }
  }

  const canSendNow = (
    bytes: number,
    priority: WsOutboundQueuePriority,
    framesAhead: number
  ): boolean =>
    framesAhead === 0 &&
    options.isWritable() &&
    bufferedAmount(priority) <= softCapBytes &&
    (options.canSend?.(bytes, false) ?? true)

  const isIdle = (bytes: number, priority: WsOutboundQueuePriority = 'normal'): boolean =>
    // Bulk takes turns with the rest, so it waits only for its own kind.
    canSendNow(
      bytes,
      priority,
      priority === 'bulk' ? lanes.bulkCount() : queuedFrames - lanes.bulkCount()
    )

  const enqueueCancelable = (
    frame: TFrame,
    enqueueOptions?: WsOutboundEnqueueOptions
  ): WsOutboundEnqueueResult => {
    if (disposed || overflowed) {
      return { accepted: false, queued: false, cancel: () => false }
    }
    const bytes = options.byteLengthOf(frame)
    if (!Number.isFinite(bytes) || bytes < 0 || bytes > maxFrameBytes) {
      failOverflow('maxFrameBytes')
      return { accepted: false, queued: false, cancel: () => false }
    }
    const priority: WsOutboundQueuePriority = enqueueOptions?.priority ?? 'normal'
    const sendable = canSendNow(
      bytes,
      priority,
      priority === 'high' ? lanes.highCount() : queuedFrames
    )
    const paced = priority !== 'high' && Boolean(options.pacing?.())
    if (sendable && !paced) {
      return {
        accepted: sendFrame(frame, priority),
        attempted: true,
        queued: false,
        cancel: () => false
      }
    }
    const queuedBytesClaim = options.claimQueuedBytes?.(bytes)
    if (options.claimQueuedBytes && !queuedBytesClaim) {
      failOverflow('claimQueuedBytes')
      return { accepted: false, queued: false, cancel: () => false }
    }
    const entry: WsOutboundLaneEntry<TFrame> = {
      frame,
      bytes,
      releaseQueuedBytes: () => {
        queuedBytesClaim?.()
        enqueueOptions?.onReleased?.()
      },
      retained: true,
      priority,
      sender: enqueueOptions?.sender
    }
    lanes.push(entry)
    queued += bytes
    queuedFrames += 1
    if (queued > maxQueuedBytes || queuedFrames > maxQueuedFrames) {
      failOverflow(queued > maxQueuedBytes ? 'maxQueuedBytes' : 'maxQueuedFrames')
      return { accepted: false, queued: false, cancel: () => false }
    }
    if (sendable || (timerAwaitsPacing && backlogOutgrowsPacing())) {
      drain()
    } else if (timer === null || (timerAwaitsPacing && priority === 'high')) {
      // Pacing never holds urgent frames, so they wait only for the socket.
      stopTimer()
      armTimer(drainPollMs)
    }
    return {
      accepted: !overflowed,
      ...(entry.retained && !entry.partlySent ? {} : { attempted: true }),
      queued: entry.retained,
      cancel: () => cancelEntry(entry)
    }
  }

  return {
    enqueue(frame: TFrame, enqueueOptions?: WsOutboundEnqueueOptions): boolean {
      return enqueueCancelable(frame, enqueueOptions).accepted
    },
    enqueueCancelable,
    isIdle,
    flush(): void {
      if (timerAwaitsPacing) {
        drain()
      }
    },
    queuedBytes: () => queued,
    evidence: () => ({
      queuedBytes: queued,
      queuedFrames,
      storageSlots: lanes.storageSlots()
    }),
    dispose(): void {
      disposed = true
      dropBacklog()
    }
  }
}
