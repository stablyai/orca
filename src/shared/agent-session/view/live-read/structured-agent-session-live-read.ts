import {
  applyLiveAgentSessionEvent,
  createStructuredAgentSessionFrameHandler,
  createStructuredAgentSessionFrameState
} from './structured-agent-session-frame-handler'
import type { AgentJournalCursor } from '../../journal/agent-session-journal-identity'
import type { AgentSessionSubscribeEvent } from '../../agent-session-wire'
import * as coalescing from './structured-agent-session-coalescer'
import {
  type AgentSessionTextAppendCapabilities,
  createAgentSessionTextAppendReader
} from './agent-session-text-append'
import {
  AGENT_SESSION_UNATTACHED_READ_GRACE_MS,
  agentSessionReadFailureText,
  isFinalAgentSessionReadRefusal,
  isUnattachedAgentSessionReadRefusal
} from '../../failures/structured-agent-session-read-refusal'
import type { AgentSessionRefusalReference } from '../../failures/agent-session-wire-refusals'
import { readAgentSessionErrorRefusal } from '../../failures/agent-session-write-failure'
import { createAgentSessionCurrentRequestsReader } from '../../requests/agent-session-current-requests-reader'
import type {
  AgentSessionCurrentRequestsPiece,
  AgentSessionCurrentRequestsRead
} from '../../requests/agent-session-current-requests-wire'
import type { StructuredAgentSessionAction } from './structured-agent-session-reducer'
import { createReconnectScheduler } from './structured-agent-session-reconnect'
import { createStructuredAgentSessionSubscribeAsks } from './structured-agent-session-subscribe-asks'
import type { StructuredAgentSessionLiveReadCredit } from './command-detail-authority'
import type { StructuredAgentSessionLiveSubscribe } from './structured-agent-session-live-subscribe'

export type { StructuredAgentSessionLiveSubscribe } from './structured-agent-session-live-subscribe'

/** Resume from the last applied cursor after stream end/failure with capped exponential backoff. */
export function startStructuredAgentSessionLiveRead(args: {
  applyRequests?: (action: StructuredAgentSessionAction) => void
  applyEvent: (event: AgentSessionSubscribeEvent, options?: { opensSubscription: true }) => void
  /** `message` is the failure's own text, for logs; `refusal` is what a surface words. */
  applyError: (message: string, refusal?: AgentSessionRefusalReference) => void
  getCursor: () => AgentJournalCursor | null
  /** Mark retained content stale until reconnect delivers. */
  onContactLost: () => void
  onHistoryReadInvalidated: () => void
  hydrate?: (shouldStop: () => boolean) => Promise<void>
  sessionId: string
  subscribe: StructuredAgentSessionLiveSubscribe
  /** How streamed text batches merge, and whether a hidden viewer holds them; defaults apply. */
  coalesce?: coalescing.StructuredAgentSessionCoalescing
  /** The appends the host advertises; opens wait for it, and null or a rejection means none. */
  textAppend?:
    | Promise<AgentSessionTextAppendCapabilities | null>
    | AgentSessionTextAppendCapabilities
  /** Whether this reader shows prompt suggestions and the host takes the param; a rejection means no. */
  promptSuggestions?: Promise<boolean> | boolean
  liveTextViewer?: Parameters<typeof createStructuredAgentSessionSubscribeAsks>[0]['liveTextViewer']
  readCurrentRequests: (
    request: AgentSessionCurrentRequestsRead
  ) => Promise<AgentSessionCurrentRequestsPiece>
  /** Calls `retryNow` when the host is likely reachable again; returns what stops listening. */
  subscribeRetryNow: (retryNow: () => void) => () => void
  /** The exact-command credit latch's view of each open and frame. */
  credit?: StructuredAgentSessionLiveReadCredit
}): {
  captureHistoryReadGuard: () => () => boolean
  flush: () => void
  dispose: () => void
} {
  let stopped = false
  let connected = false
  // Terminal refusals stop this run’s reconnects; reopening the chat starts a new run.
  let failedFinally = false
  let unattachedSince: number | null = null
  let opening = false
  let openGeneration = 0
  let unsubscribe = (): void => {}
  const frame = createStructuredAgentSessionFrameState()
  const asks = createStructuredAgentSessionSubscribeAsks(args)
  const coalescer = coalescing.createStructuredAgentSessionEventCoalescer((event) => {
    if (!frame.shouldStopCoalescedEvent()) {
      applyLiveEvent(event)
    }
  }, args.coalesce)
  const reconnectScheduler = createReconnectScheduler({
    shouldStop: () => stopped || connected || failedFinally,
    reconnect: () => void open()
  })
  const loseContact = (): void => {
    connected = false
    // Flush before marking contact lost or buffered frames would appear to restore contact.
    coalescer.flush()
    requestReader.invalidate()
    args.onContactLost()
    reconnectScheduler.schedule()
  }
  const isCurrentOpenGeneration = (candidate: number): boolean =>
    !stopped && candidate === openGeneration
  const clearUnattachedReadGrace = (): null => (unattachedSince = null)
  /** Older hosts can transiently refuse reads during attach/close. Reconnect through the grace window;
   * report persistent refusal afterwards instead of leaving an endless spinner. */
  const applyReadFailure = (error: unknown): void => {
    const refusal = readAgentSessionErrorRefusal(error)
    failedFinally = isFinalAgentSessionReadRefusal(refusal)
    args.applyError(agentSessionReadFailureText(error), ...(refusal ? [refusal] : []))
  }
  const reportReadFailure = (error: unknown): void => {
    if (!isUnattachedAgentSessionReadRefusal(error)) {
      clearUnattachedReadGrace()
      applyReadFailure(error)
      return
    }
    const now = Date.now()
    unattachedSince ??= now
    if (now - unattachedSince >= AGENT_SESSION_UNATTACHED_READ_GRACE_MS) {
      applyReadFailure(error)
    }
  }
  const captureHistoryReadGuard = (): (() => boolean) => {
    const readOpenGeneration = openGeneration
    const readStateGeneration = frame.stateGeneration
    return () =>
      !isCurrentOpenGeneration(readOpenGeneration) || readStateGeneration !== frame.stateGeneration
  }
  const requestReader = createAgentSessionCurrentRequestsReader({
    read: args.readCurrentRequests,
    complete: (marker, items) => args.applyRequests?.({ type: 'requests-complete', marker, items }),
    replaceMarker: (marker) => args.applyRequests?.({ type: 'requests-marker', marker }),
    fail: (marker) => args.applyRequests?.({ type: 'requests-failed', marker }),
    error: reportReadFailure
  })
  // A reachable-again host should bypass outage-expanded retry delay for both stream and requests.
  const stopHostContactWatch = args.subscribeRetryNow(() => {
    reconnectScheduler.retryNow()
    requestReader.retryNow()
  })
  const applyLiveEvent = (
    event: AgentSessionSubscribeEvent,
    options?: { opensSubscription: true }
  ): void => {
    if (event.type === 'batch' && event.promptSuggestion !== undefined) {
      args.liveTextViewer?.suggestions?.observe(event.promptSuggestion)
    }
    applyLiveAgentSessionEvent(
      frame,
      { applyEvent: args.applyEvent, getCursor: args.getCursor, isStopped: () => stopped },
      requestReader,
      event,
      options
    )
  }
  /** Resume from the last applied cursor on a new stream, which starts with whole items. */
  const replaceStream = (eventOpenGeneration: number): void => {
    frame.replacedOpenGeneration = eventOpenGeneration
    asks.refuseAppends()
    if (!connected) {
      // Still opening: retry later; the open drops its handle when it lands.
      loseContact()
      return
    }
    unsubscribe()
    unsubscribe = (): void => {}
    connected = false
    void open()
  }
  const handleEvent = createStructuredAgentSessionFrameHandler(
    { ...args, applyEvent: applyLiveEvent },
    frame,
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
    }
  )
  async function open(): Promise<void> {
    if (stopped || connected) {
      return
    }
    if (opening) {
      reconnectScheduler.schedule()
      return
    }
    opening = true
    coalescer.flush()
    if (stopped) {
      opening = false
      return
    }
    const currentOpenGeneration = ++openGeneration
    args.credit?.openGenerationAdvanced(currentOpenGeneration)
    frame.openingFrameGeneration = currentOpenGeneration
    requestReader.invalidate()
    args.onHistoryReadInvalidated()
    unsubscribe()
    unsubscribe = (): void => {}
    try {
      // Local reads answer at once, so their subscribe still goes out in the same turn.
      const asked = asks.read()
      const { textAppend, capabilities } = asked instanceof Promise ? await asked : asked
      if (!isCurrentOpenGeneration(currentOpenGeneration)) {
        return
      }
      let closedDuringOpen = false
      const cursor = args.getCursor()
      args.credit?.subscribeCursor(currentOpenGeneration, cursor)
      frame.readTextAppends = textAppend ? createAgentSessionTextAppendReader(textAppend) : null
      const handle = await args.subscribe(
        {
          sessionId: args.sessionId,
          ...(cursor ? { cursor } : {}),
          ...(capabilities ? { capabilities } : {})
        },
        (event, runtimeId) => {
          closedDuringOpen ||= event.type === 'end'
          handleEvent(event, currentOpenGeneration, runtimeId)
        },
        (error) => {
          if (!isCurrentOpenGeneration(currentOpenGeneration)) {
            return
          }
          closedDuringOpen = true
          asks.refuseOn(error)
          reportReadFailure(error)
          loseContact()
        },
        () => {
          if (!isCurrentOpenGeneration(currentOpenGeneration)) {
            return
          }
          closedDuringOpen = true
          loseContact()
        }
      )
      if (
        !isCurrentOpenGeneration(currentOpenGeneration) ||
        closedDuringOpen ||
        frame.replacedOpenGeneration === currentOpenGeneration
      ) {
        handle.unsubscribe()
        if (isCurrentOpenGeneration(currentOpenGeneration)) {
          reconnectScheduler.schedule()
        }
      } else {
        connected = true
        unsubscribe = handle.unsubscribe
      }
    } catch (error) {
      if (!isCurrentOpenGeneration(currentOpenGeneration)) {
        return
      }
      asks.refuseOn(error)
      reportReadFailure(error)
      loseContact()
    } finally {
      if (currentOpenGeneration === openGeneration) {
        opening = false
      }
    }
  }
  if (args.hydrate) {
    const shouldStopInitialRead = captureHistoryReadGuard()
    void args
      .hydrate(shouldStopInitialRead)
      .then(() => {
        if (shouldStopInitialRead()) {
          return
        }
        clearUnattachedReadGrace()
        return open()
      })
      .catch((error) => {
        if (!shouldStopInitialRead()) {
          reportReadFailure(error)
          reconnectScheduler.schedule()
        }
      })
  } else {
    void open()
  }
  return {
    captureHistoryReadGuard,
    flush: () => coalescer.flush(),
    dispose: () => {
      stopped = true
      requestReader.invalidate()
      openGeneration += 1
      args.onHistoryReadInvalidated()
      stopHostContactWatch()
      reconnectScheduler.dispose()
      coalescer.dispose()
      asks.dispose()
      unsubscribe()
    }
  }
}
