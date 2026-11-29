import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from './agent-session-current-requests-capability'
import type { AgentSessionCurrentRequestsAction } from './agent-session-current-requests'
import type { AgentSessionSubscribeEvent } from '../agent-session-wire'
import { isAdmissibleAgentJournalRenderItem } from '../journal/agent-session-journal-schemas'
import { readAgentSessionErrorRefusal } from '../failures/agent-session-write-failure'
import { isFinalAgentSessionReadRefusal } from '../failures/structured-agent-session-read-refusal'
import { createReconnectScheduler } from '../view/live-read/structured-agent-session-reconnect'
import type {
  AgentSessionCurrentRequestsMarker,
  AgentSessionCurrentRequestsPiece,
  AgentSessionCurrentRequestsRead
} from './agent-session-current-requests-wire'

/** One in-flight piece per owner, including replacement subscriptions awaiting an old reply. */
export function createAgentSessionCurrentRequestsReader(args: {
  read: (request: AgentSessionCurrentRequestsRead) => Promise<AgentSessionCurrentRequestsPiece>
  /** A restart's marker, a complete answer, and the marker a failure that will not be retried gave up on. */
  apply?: (action: AgentSessionCurrentRequestsAction) => void
  /** Only failures that will not be retried are reported. */
  error: (error: unknown) => void
}) {
  let generation = 0
  let desired: AgentSessionCurrentRequestsMarker | undefined
  let running = false
  let attempted: string | undefined
  let failedVersion: string | undefined
  // A read that failed in transit re-reads the same version with the stream's reconnect backoff.
  const retry = createReconnectScheduler({
    shouldStop: () => desired === undefined || desired.version !== failedVersion,
    reconnect: () => {
      attempted = undefined
      void pump()
    }
  })
  async function pump(): Promise<void> {
    if (running || !desired || attempted === desired.version) {
      return
    }
    running = true
    const ownedGeneration = generation
    let marker = desired
    attempted = marker.version
    let cursor = 0
    const chunks: string[] = []
    const current = () => generation === ownedGeneration && desired?.version === marker.version
    let reading = false
    try {
      while (current()) {
        reading = true
        const piece = await args.read({
          sessionId: marker.sessionId,
          version: marker.version,
          cursor
        })
        reading = false
        if (!current()) {
          return
        }
        if (piece.restart) {
          if (
            piece.marker.sessionId !== marker.sessionId ||
            piece.marker.version === marker.version ||
            piece.marker.contract !== AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY
          ) {
            throw new Error('Invalid request owner')
          }
          desired = marker = piece.marker
          attempted = marker.version
          args.apply?.({ type: 'requests-marker', marker })
          chunks.length = 0
          cursor = 0
          continue
        }
        if (
          piece.marker.version !== marker.version ||
          piece.marker.owner !== marker.owner ||
          piece.marker.epoch !== marker.epoch ||
          piece.marker.sessionId !== marker.sessionId
        ) {
          throw new Error('Current-request version changed')
        }
        chunks.push(piece.json)
        if (piece.nextCursor === null) {
          const value: unknown = JSON.parse(chunks.join(''))
          if (
            !Array.isArray(value) ||
            !value.every(isAdmissibleAgentJournalRenderItem) ||
            !value.every(
              (item) =>
                (item.body.kind === 'approval' || item.body.kind === 'question') &&
                item.body.resolution.state === 'pending'
            )
          ) {
            throw new Error('Invalid current requests')
          }
          retry.reset()
          args.apply?.({ type: 'requests-complete', marker, items: value })
          return
        }
        if (!Number.isSafeInteger(piece.nextCursor) || piece.nextCursor <= cursor) {
          throw new Error('Invalid current-request cursor')
        }
        cursor = piece.nextCursor
      }
    } catch (error) {
      // Answers that break the contract fail the same way again; only transport and host failures retry.
      if (!current()) {
        return
      }
      if (reading && !isFinalAgentSessionReadRefusal(readAgentSessionErrorRefusal(error))) {
        failedVersion = marker.version
        retry.schedule()
      } else {
        args.apply?.({ type: 'requests-failed', marker })
        args.error(error)
      }
    } finally {
      running = false
      void pump()
    }
  }
  return {
    observe(marker: AgentSessionCurrentRequestsMarker | undefined): void {
      if (marker && marker.contract !== AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY) {
        return
      }
      if (desired?.version === marker?.version) {
        return
      }
      if (
        marker &&
        desired?.publisher === marker.publisher &&
        marker.revision <= desired.revision
      ) {
        return
      }
      desired = marker
      void pump()
    },
    invalidate(): void {
      generation += 1
      desired = undefined
      attempted = undefined
      retry.dispose()
      retry.reset()
    }
  }
}

/** A marker qualifies only the frame it rides on: this reader's session, on both the frame and the
 *  marker, and the frame's own journal epoch. Any other is treated as absent, before the reducer
 *  and the reader see it; a frame without one is returned as it is. */
export function qualifyRequestMarker(
  event: AgentSessionSubscribeEvent | null,
  sessionId: string
): AgentSessionSubscribeEvent | null {
  if (!event || event.type === 'end' || !event.currentRequests) {
    return event
  }
  const marker = event.currentRequests
  const epoch = event.type === 'batch' ? event.batch.cursor.epoch : event.page.epoch
  if (event.sessionId === sessionId && marker.sessionId === sessionId && marker.epoch === epoch) {
    return event
  }
  const { currentRequests: _unqualified, ...rest } = event
  return rest
}
