import type { AgentSessionRecord } from '../../lifecycle/agent-session-record'
import type { AgentSessionPendingModelChange } from '../../lifecycle/provider-switch/agent-session-provider-switch'

/** Replaces the provider options or sets the permission mode, never both, so neither write
 *  touches the other. */
export type AgentSessionOptionsReplacement = {
  sessionId: string
  fence: number
  now: number
  expectedUpdatedAt?: number
  expectedOptions?: Readonly<Record<string, string>>
} & (
  | {
      options: Readonly<Record<string, string>>
      /** Present only when an update records, merges, or explicitly clears a pending same-agent model change. */
      pendingModelChange?: AgentSessionPendingModelChange | null
    }
  | {
      permissionMode: string
      expectedAtRest?: boolean
      expectedPermissionMode?: string
      expectedPermissionModeOrigin?: AgentSessionRecord['permissionModeOrigin']
    }
)
