// Read-only request-show resolves mutations whose response was lost in transit.

export const MUTATION_REQUEST_STATES = ['completed', 'pending', 'absent'] as const

export type OrchestrationMutationRequestState = (typeof MUTATION_REQUEST_STATES)[number]

export type OrchestrationMutationLedgerRetention = {
  receiptCount: number
  prunedCount: number
  lastPrunedAt: string | null
  maxRows: number
  maxAgeDays: number
}

export type OrchestrationMutationRequestShowResult = {
  requestId: string
  state: OrchestrationMutationRequestState
  method?: string
  createdAt?: string
  updatedAt?: string
  receipt?: unknown
  ledgerRetention?: OrchestrationMutationLedgerRetention
  // Ship absent’s ambiguous interpretation so callers cannot silently soften it.
  interpretation: string
}

export function describeMutationRequestState(params: {
  requestId: string
  state: OrchestrationMutationRequestState
  method?: string
  ledgerRetention?: OrchestrationMutationLedgerRetention
}): string {
  const { requestId, state, method, ledgerRetention } = params
  if (state === 'completed') {
    return `Request ${requestId} already took effect${method ? ` (${method})` : ''}. Replaying it with --retry-request ${requestId} returns the recorded outcome and starts nothing new.`
  }
  if (state === 'pending') {
    return `Request ${requestId} was accepted${method ? ` by ${method}` : ''} but its outcome is not recorded yet. The original mutation may still be running, or Orca may have restarted before recording its outcome. Wait for the original command when it is still running; otherwise replay it with --retry-request ${requestId}. Do not issue a fresh mutation.`
  }
  if (ledgerRetention && ledgerRetention.prunedCount === 0) {
    return `No receipt for request ${requestId} under this caller identity. No receipts have been pruned on this Orca runtime (pruned_count=0; retention ${ledgerRetention.maxAgeDays}d / ${ledgerRetention.maxRows} rows), so this request was never recorded under this caller identity.`
  }
  if (ledgerRetention && ledgerRetention.prunedCount > 0) {
    return `No receipt for request ${requestId} under this caller identity. This runtime has pruned ${ledgerRetention.prunedCount} completed receipt(s) (last pruned at ${ledgerRetention.lastPrunedAt ?? 'unknown'}; retention ${ledgerRetention.maxAgeDays}d / ${ledgerRetention.maxRows} rows), so absent does not distinguish a request that was never accepted from one whose receipt was pruned.`
  }
  return `No receipt for request ${requestId} under this caller identity. It never reached this Orca runtime, failed before recording anything, or its receipt was pruned. Absent is not proof that nothing happened.`
}
