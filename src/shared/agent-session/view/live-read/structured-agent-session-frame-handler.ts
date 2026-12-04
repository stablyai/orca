import { orderedSubscriptionFrames } from './agent-session-frame-fields'
import type { AgentSessionSubscribeEvent } from '../../agent-session-wire'
import type { createAgentSessionTextAppendReader } from './agent-session-text-append'
import type { createStructuredAgentSessionEventCoalescer } from './structured-agent-session-coalescer'
import type { createReconnectScheduler } from './structured-agent-session-reconnect'
import type { createAgentSessionCurrentRequestsReader } from '../../requests/agent-session-current-requests-reader'
import type { createStructuredAgentSessionSubscribeAsks } from './structured-agent-session-subscribe-asks'
import type { StructuredAgentSessionLiveReadCredit } from './command-detail-authority'

type StructuredAgentSessionFrameState = {
  /** The open generation whose first frame has not arrived yet. */
  acceptFrame: ReturnType<typeof orderedSubscriptionFrames>
  openingFrameGeneration: number
  stateGeneration: number
  readTextAppends: ReturnType<typeof createAgentSessionTextAppendReader> | null
  /** An open whose stream must not be applied further; the next open replaces it. */
  replacedOpenGeneration: number
  shouldStopCoalescedEvent: () => boolean
}

export function createStructuredAgentSessionFrameState(): StructuredAgentSessionFrameState {
  return {
    acceptFrame: orderedSubscriptionFrames(),
    openingFrameGeneration: 0,
    stateGeneration: 0,
    readTextAppends: null,
    replacedOpenGeneration: 0,
    shouldStopCoalescedEvent: () => true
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
    if (received.type !== 'end' && !frame.acceptFrame(received.frameSequence)) {
      replaceStream(eventOpenGeneration)
      return
    }
    const { readTextAppends } = frame
    const event = readTextAppends ? readTextAppends(received) : received
    if (!event) {
      asks.refuseAppends()
      replaceStream(eventOpenGeneration)
      return
    }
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
        requestReader.observe(event.currentRequests)
      }
      return
    }
    frame.shouldStopCoalescedEvent = captureHistoryReadGuard()
    coalescer.push(event)
    if (event.type !== 'end' && event.currentRequests?.sessionId === args.sessionId) {
      requestReader.observe(event.currentRequests)
    }
  }
}
