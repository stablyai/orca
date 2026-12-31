export const OUTBOUND_WEBHOOKS_RUNTIME_CAPABILITY = 'outbound-webhooks.v1' as const

export const OUTBOUND_AGENT_EVENT_TYPES = [
  'agent.completed',
  'agent.failed',
  'agent.cancelled',
  'agent.approval_required',
  'agent.question',
  'agent.attention_required'
] as const

export type OutboundAgentEventType = (typeof OUTBOUND_AGENT_EVENT_TYPES)[number]

export const OUTBOUND_AGENT_EVENT_SUMMARIES: Readonly<Record<OutboundAgentEventType, string>> = {
  'agent.completed': 'Agent turn completed.',
  'agent.failed': 'Agent turn failed.',
  'agent.cancelled': 'Agent turn was cancelled.',
  'agent.approval_required': 'Agent requires approval.',
  'agent.question': 'Agent has a question.',
  'agent.attention_required': 'Agent requires attention.'
}

export type OutboundAgentEventSource = 'terminal' | 'chat'

/** Minimal, provider-independent agent lifecycle envelope. Never carries prompts, transcripts, terminal output, filesystem paths, or raw error text. */
export type OutboundAgentEvent = {
  schemaVersion: 1
  eventId: string
  timestamp: string
  type: OutboundAgentEventType
  source: OutboundAgentEventSource
  /** Publishing Orca runtime instance identifier. */
  hostId: string
  /** Execution host where the agent ran (e.g. 'local', 'ssh:...', 'runtime:...'), when known. */
  executionHostId?: string
  /** Opaque workspace reference ('wt2:...' or 'folder:...'); never a raw filesystem path. */
  workspaceId?: string
  sessionId?: string
  terminalHandle?: string
  agent?: string
  state: string
  outcome?: string
  runId?: string
  taskId?: string
  dispatchId?: string
  summary: string
}

export type OutboundWebhookFilters = {
  executionHostId?: string
  workspaceId?: string
  sessionId?: string
  dispatchId?: string
  agent?: string
}

export type OutboundWebhookDiagnostics = {
  lastDeliveryAt: number | null
  lastStatus: number | null
  lastError: string | null
  consecutiveFailures: number
  droppedCount: number
}

export type OutboundWebhookPausedReason =
  | 'device_revoked'
  | 'secret_unreadable'
  | 'pairing_unavailable'
  | 'store_paused'

export const OUTBOUND_WEBHOOK_ERROR_CODES = [
  'idempotency_conflict',
  'invalid_argument',
  'invalid_destination',
  'destination_unreachable',
  'not_found',
  'device_revoked',
  'pairing_unavailable',
  'pairing_changed',
  'secret_storage_unavailable',
  'store_paused',
  'store_unreadable',
  'store_corrupt',
  'store_invalid_schema',
  'limit_exceeded',
  'service_disposed'
] as const

export type OutboundWebhookErrorCode = (typeof OUTBOUND_WEBHOOK_ERROR_CODES)[number]

export class OutboundWebhookError extends Error {
  constructor(
    readonly code: OutboundWebhookErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'OutboundWebhookError'
  }
}

export type OutboundWebhookView = {
  id: string
  name: string | null
  /** Origin + masked path (query/hash omitted) so URLs with path tokens are never echoed back. */
  urlDisplay: string
  events: OutboundAgentEventType[]
  filters: OutboundWebhookFilters
  /** Effective delivery status: true only when user-enabled and not paused. */
  enabled: boolean
  pausedReason: OutboundWebhookPausedReason | null
  createdByDeviceId: string | null
  createdAt: number
  updatedAt: number
  diagnostics: OutboundWebhookDiagnostics
}

export type OutboundWebhookTestResult = {
  delivered: boolean
  status: number | null
  error: string | null
  eventId: string
}
