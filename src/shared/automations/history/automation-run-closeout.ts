/** Native-only closeout evidence. No RPC may accept this record from a job. */
export type AutomationCloseoutBinding = {
  automationId: string
  runId: string
  workspaceId: string
  sessionId: string
  launchOperationId: string
  promptMessageId: string
  runtimeFence: number
  contextGeneration: number
  homeSessionId: string
}

export type AutomationCompletionReceipt = {
  schemaVersion: 1
  receiptId: string
  jobKey: string
  kind: 'completion' | 'delivered'
  outcome: 'success' | 'no-work' | 'failed'
  completedAt: number
  summary: string
  openWork: readonly { summary: string; owner: string }[]
  sources: readonly string[]
  evidence: readonly { uri: string; messageId?: string }[]
  artifacts: readonly { uri: string; sha256: string; size: number }[]
  recovery: string
}

export type AutomationCloseoutHold =
  | 'awaiting-receipt'
  | 'failed-receipt'
  | 'failed-run'
  | 'awaiting-final-turn'
  | 'return-failed'
  | 'awaiting-home-return'
  | 'identity-changed'
  | 'policy-disabled'
  | 'input-custody-unavailable'

export type AutomationRunCloseout = {
  schemaVersion: 1
  /** Captured at the trusted fresh launch, never inferred for retained runs. */
  binding: AutomationCloseoutBinding
  policy: { activationId: string; activatedAt: number }
  receipt?: {
    binding: AutomationCloseoutBinding
    body: AutomationCompletionReceipt
    sha256: string
  }
  finalTurn?: {
    promptMessageId: string
    turnItemId: string
    journalCursor: string
    outcome: 'success' | 'failed' | 'interrupted'
  }
  homeReturn?: {
    homeSessionId: string
    itemId: string
    journalCursor: string
    receiptSha256: string
  }
  /** Storage acceptance, never evidence that Home or a person read the result. */
  returnError?: string
  state: 'retained'
  reason: AutomationCloseoutHold
}

/** The marker survives policy rollback; legacy cleanup never owns these resources. */
export function hasAutomationReceiptCloseout(run: { closeout?: unknown }): boolean {
  return run.closeout !== undefined
}
