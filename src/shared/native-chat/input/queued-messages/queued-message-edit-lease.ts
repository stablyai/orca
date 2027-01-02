import type {
  AgentSessionQueuedMessageEditHoldParams,
  AgentSessionQueuedMessageEditHoldResult
} from '../../../agent-session/requests/agent-session-queued-message-wire'

/** A quarter of the host's two-minute lease. */
const QUEUED_EDIT_LEASE_RENEW_MS = 30_000

/** Work already started, or a removal to run only if the host still has the text the edit began on. */
export type QueuedEditLeaseEnding = Promise<unknown> | (() => Promise<unknown>)

export type QueuedEditLease = {
  acquired: Promise<AgentSessionQueuedMessageEditHoldResult>
  /** Lets the queue have the message again, once `after` has settled. */
  end: (after?: QueuedEditLeaseEnding) => void
}

export type QueuedEditLeaseLoss = {
  lease: QueuedEditLease
  expected: string
  status: 'changed' | 'gone' | 'not-editable'
}

export function startQueuedEditLease(args: {
  sessionId: string
  messageId: string
  editId: string
  expectedBodyFingerprint: string
  onLost: (loss: QueuedEditLeaseLoss) => void
  request: (
    params: AgentSessionQueuedMessageEditHoldParams
  ) => Promise<AgentSessionQueuedMessageEditHoldResult>
}): QueuedEditLease {
  const { sessionId, messageId, editId, expectedBodyFingerprint, request } = args
  let ended = false
  let held = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const call = (action: AgentSessionQueuedMessageEditHoldParams['action']) =>
    request(
      action === 'acquire'
        ? { sessionId, messageId, editId, action, expectedBodyFingerprint }
        : { sessionId, messageId, editId, action }
    )
  const acquired = call('acquire')
  // Release follows a pending acquisition or renewal.
  let chain: Promise<unknown> = acquired.catch(() => undefined)
  const keepAlive = (answer: AgentSessionQueuedMessageEditHoldResult | undefined): void => {
    if (ended) {
      return
    }
    if (
      answer?.status === 'changed' ||
      answer?.status === 'gone' ||
      answer?.status === 'not-editable'
    ) {
      args.onLost({ lease, expected: expectedBodyFingerprint, status: answer.status })
    } else if (answer?.status === 'expired') {
      held = false
      send('acquire')
    } else if (answer === undefined || answer.status === 'held') {
      held ||= answer?.status === 'held'
      timer = setTimeout(() => send(held ? 'renew' : 'acquire'), QUEUED_EDIT_LEASE_RENEW_MS)
    }
  }
  const failed = (error: unknown): void => {
    console.warn('[queued-message-edit] edit hold request failed', error)
    keepAlive(undefined)
  }
  const send = (action: 'acquire' | 'renew'): void => {
    chain = chain.then(() => (ended ? undefined : call(action))).then(keepAlive, failed)
  }
  void acquired.then(keepAlive, failed)
  const removeUnchanged = async (remove: () => Promise<unknown>): Promise<void> => {
    // Only `acquire` compares the text; `renew` does not.
    if ((await call('acquire')).status === 'held') {
      await remove()
    }
  }
  const lease: QueuedEditLease = {
    acquired,
    end: (after) => {
      if (ended) {
        return
      }
      ended = true
      clearTimeout(timer)
      chain = chain
        .then(() => (typeof after === 'function' ? removeUnchanged(after) : after))
        .catch(() => undefined)
        .then(() => call('release'))
        .catch((error: unknown) => {
          console.warn('[queued-message-edit] edit hold release failed', error)
        })
    }
  }
  return lease
}
