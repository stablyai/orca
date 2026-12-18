import type { AgentJournalCursor } from '../../journal/agent-session-journal-identity'
import type { AgentSessionSubscribeEvent } from '../../agent-session-wire'
import { admitsAgentSessionBatch } from './structured-agent-session-batch-admission'
import type { createAgentSessionTextAppendReader } from './agent-session-text-append'
import type { createStructuredAgentSessionEventCoalescer } from './structured-agent-session-coalescer'
import type { createReconnectScheduler } from './structured-agent-session-reconnect'
import {
  qualifyRequestMarker,
  type createAgentSessionCurrentRequestsReader
} from '../../requests/agent-session-current-requests-reader'
import type { createStructuredAgentSessionSubscribeAsks } from './structured-agent-session-subscribe-asks'
import type { StructuredAgentSessionLiveReadCredit } from './command-detail-authority'

type StructuredAgentSessionFrameState = {
  /** The open generation whose first frame has not arrived yet. */
  openingFrameGeneration: number
  stateGeneration: number
  readTextAppends: ReturnType<typeof createAgentSessionTextAppendReader> | null
  /** An open whose stream must not be applied further; the next open replaces it. */
  replacedOpenGeneration: number
  shouldStopCoalescedEvent: () => boolean
  /** Latest applied live cursor (hydrate only runs while epoch is null, so live frames own epoch transitions). */
  appliedCursor: AgentJournalCursor | null
}

export function createStructuredAgentSessionFrameState(): StructuredAgentSessionFrameState {
  return {
    openingFrameGeneration: 0,
    stateGeneration: 0,
    readTextAppends: null,
    replacedOpenGeneration: 0,
    shouldStopCoalescedEvent: () => true,
    appliedCursor: null
  }
}

export function applyLiveAgentSessionEvent(
  frame: StructuredAgentSessionFrameState,
  args: {
    applyEvent: (event: AgentSessionSubscribeEvent, options?: { opensSubscription: true }) => void
    getCursor: () => AgentJournalCursor | null
    isStopped: () => boolean
  },
  requestReader: ReturnType<typeof createAgentSessionCurrentRequestsReader>,
  event: AgentSessionSubscribeEvent,
  options?: { opensSubscription: true }
): void {
  if (event.type === 'end') {
    args.applyEvent(event, options)
    return
  }
  let admitted = true
  if (event.type === 'snapshot' || event.type === 'reset') {
    frame.appliedCursor = event.page.liveCursor ?? event.page.window.nextCursor
  } else {
    const stored = args.getCursor()
    const live = frame.appliedCursor
    const cursor =
      live && (!stored || stored.epoch !== live.epoch || live.sequence >= stored.sequence)
        ? live
        : stored
    admitted = admitsAgentSessionBatch({ epoch: cursor?.epoch ?? null, cursor }, event.batch.cursor)
    if (admitted) {
      frame.appliedCursor = event.batch.cursor
    }
  }
  args.applyEvent(event, options)
  if (args.isStopped() || !admitted) {
    return
  }
  if (options?.opensSubscription || event.currentRequests) {
    requestReader.observe(event.currentRequests)
  }
}

export function createStructuredAgentSessionFrameHandler(
  args: {
    sessionId: string
    applyEvent: (event: AgentSessionSubscribeEvent, options?: { opensSubscription: true }) => void
    onHistoryReadInvalidated: () => void
    credit?: StructuredAgentSessionLiveReadCredit
  },
  frame: StructuredAgentSessionFrameState,
  {
    asks,
    coalescer,
    reconnectScheduler,
    requestReader,
    captureHistoryReadGuard,
    clearUnattachedReadGrace,
    isCurrentOpenGeneration,
    loseContact,
    replaceStream
  }: {
    asks: ReturnType<typeof createStructuredAgentSessionSubscribeAsks>
    coalescer: ReturnType<typeof createStructuredAgentSessionEventCoalescer>
    reconnectScheduler: ReturnType<typeof createReconnectScheduler>
    requestReader: ReturnType<typeof createAgentSessionCurrentRequestsReader>
    captureHistoryReadGuard: () => () => boolean
    clearUnattachedReadGrace: () => null
    isCurrentOpenGeneration: (candidate: number) => boolean
    loseContact: () => void
    replaceStream: (eventOpenGeneration: number) => void
  }
) {
  return (
    received: AgentSessionSubscribeEvent,
    eventOpenGeneration: number,
    runtimeId: string | undefined
  ): void => {
    if (
      !isCurrentOpenGeneration(eventOpenGeneration) ||
      eventOpenGeneration === frame.replacedOpenGeneration
    ) {
      return
    }
    const { readTextAppends } = frame
    const read = readTextAppends ? readTextAppends(received) : received
    if (!read) {
      replaceStream(eventOpenGeneration)
      return
    }
    const event = qualifyRequestMarker(read, args.sessionId)
    clearUnattachedReadGrace()
    args.credit?.observeFrame(event, eventOpenGeneration, runtimeId)
    // Note delivered frames; local subscribe can resolve before the host refuses opening.
    if (event.type !== 'end') {
      reconnectScheduler.noteDelivered()
    }
    if (event.type === 'snapshot' || event.type === 'reset') {
      requestReader.invalidate()
      coalescer.flush()
      if (!isCurrentOpenGeneration(eventOpenGeneration)) {
        return
      }
      frame.stateGeneration += 1
      args.onHistoryReadInvalidated()
      if (!isCurrentOpenGeneration(eventOpenGeneration)) {
        return
      }
    } else if (event.type === 'end') {
      loseContact()
    }
    const opensSubscription =
      event.type !== 'end' && frame.openingFrameGeneration === eventOpenGeneration
    if (opensSubscription) {
      frame.openingFrameGeneration = 0
      asks.registered()
    }
    // First resumed batch replaces detached state; apply alone so coalescing cannot turn it into unchanged state.
    if (opensSubscription) {
      coalescer.flush()
      if (isCurrentOpenGeneration(eventOpenGeneration)) {
        args.applyEvent(event, { opensSubscription: true })
      }
      return
    }
    frame.shouldStopCoalescedEvent = captureHistoryReadGuard()
    coalescer.push(event)
  }
}
