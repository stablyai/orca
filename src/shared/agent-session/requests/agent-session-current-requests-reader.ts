import type { AgentSessionSubscribeEvent } from '../agent-session-wire'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from './agent-session-current-requests-capability'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { isAdmissibleAgentJournalRenderItem } from '../journal/agent-session-journal-schemas'
import { readAgentSessionErrorRefusal } from '../failures/agent-session-write-failure'
import { isFinalAgentSessionReadRefusal } from '../failures/structured-agent-session-read-refusal'
import { createReconnectScheduler } from '../view/live-read/structured-agent-session-reconnect'
import type {
  AgentSessionCurrentRequestsMarker,
  AgentSessionCurrentRequestsPiece,
  AgentSessionCurrentRequestsRead
} from './agent-session-current-requests-wire'

function readRpcErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined
  }
  if ('code' in error && typeof error.code === 'string') {
    return error.code
  }
  if (
    'response' in error &&
    typeof error.response === 'object' &&
    error.response !== null &&
    'error' in error.response &&
    typeof error.response.error === 'object' &&
    error.response.error !== null &&
    'code' in error.response.error &&
    typeof error.response.error.code === 'string'
  ) {
    return error.response.error.code
  }
  return undefined
}

function isPermanentCurrentRequestsReadRefusal(error: unknown): boolean {
  if (isFinalAgentSessionReadRefusal(readAgentSessionErrorRefusal(error))) {
    return true
  }
  const code = readRpcErrorCode(error)
  return code === 'method_not_found' || code === 'method_not_supported'
}

/** One in-flight piece per owner, including replacement subscriptions awaiting an old reply. */
export function createAgentSessionCurrentRequestsReader(args: {
  read: (request: AgentSessionCurrentRequestsRead) => Promise<AgentSessionCurrentRequestsPiece>
  complete: (marker: AgentSessionCurrentRequestsMarker, items: AgentJournalRenderItem[]) => void
  replaceMarker: (marker: AgentSessionCurrentRequestsMarker) => void
  fail?: (marker: AgentSessionCurrentRequestsMarker) => void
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
          args.replaceMarker(marker)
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
          // A newer version can finish while the previous version still has a retry scheduled.
          retry.dispose()
          retry.reset()
          args.complete(marker, value)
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
      if (reading && !isPermanentCurrentRequestsReadRefusal(error)) {
        failedVersion = marker.version
        args.fail?.(marker)
        retry.schedule()
      } else {
        args.fail?.(marker)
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
    retryNow(): void {
      retry.retryNow()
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

/** Drop markers that do not name this session and frame epoch; pass valid or markerless frames through uncopied. */
export function qualifyRequestMarker(
  event: AgentSessionSubscribeEvent,
  sessionId: string
): AgentSessionSubscribeEvent {
  if (event.type === 'end' || !event.currentRequests) {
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
