import type { AgentMessageSender } from '../journal/agent-session-message-source'
import type { OrchestrationPartyLocationResult } from '../../orchestration/orchestration-caller-status'
import type { AgentSessionWorkspaceKind } from '../lifecycle/agent-session-record'

/** `project`: the repo itself left the catalog, so its files may still be on disk. */
export type StructuredSessionRemovedWorkspaceKind = AgentSessionWorkspaceKind | 'project'

export type StructuredSessionOpenTarget = { sessionId: string; worktreeId: string; agent?: string }
export type StructuredSessionOpenSource =
  | {
      kind: 'history'
      structuredSession: { sessionId: string; workspaceId: string }
      agent?: string
    }
  | ({ kind: 'notification' } & StructuredSessionOpenTarget)
  | {
      kind: 'sender'
      party: AgentMessageSender['party']
      messageIds: readonly string[]
      fallback?: StructuredSessionOpenTarget
      displayName?: string
    }
export type StructuredSessionOpenFailure = {
  reason: 'gone' | 'workspace-missing' | 'unknown' | 'unsupported' | 'unreachable'
  beforeEffects: boolean
  code?: string
  surface?: 'terminal'
  workspaceKind?: StructuredSessionRemovedWorkspaceKind
  /** With `unknown`: the paired server (environment ID) the answering host started it on. */
  pairedServer?: string
  /** Host-independent peer key fingerprint for `pairedServer`, when the answering host reports it. */
  pairedServerFingerprint?: string
  detail?: string // Raw cause for a details disclosure; never decides a remedy.
}
export type StructuredSessionOpenTab = {
  id: string
  sessionId: string
  agent?: string
  title?: string
  /** Kept local to the caller without publishing a desktop tab (e.g., reading a background Look around). */
  tabless?: true
  /** Another desktop window owns the chat and shows it. */
  inOwnerWindow?: true
}
export type StructuredSessionOpenInventoryRecheck = {
  recheck: StructuredSessionOpenTarget
  failure: StructuredSessionOpenFailure
}
export type StructuredSessionOpenResult =
  | { kind: 'opened'; target: StructuredSessionOpenTarget; tab: StructuredSessionOpenTab }
  /** `environmentId`: another paired server's terminal (`null` = redirected to local; `undefined` = answering host). */
  | { kind: 'terminal'; handle: string; environmentId?: string | null; peerFingerprint?: string }
  | { kind: 'failed'; failure: StructuredSessionOpenFailure }
  | { kind: 'superseded' }

type Located =
  | OrchestrationPartyLocationResult
  | StructuredSessionOpenFailure
  | StructuredSessionOpenInventoryRecheck
type StructuredSessionRevealTarget = StructuredSessionOpenTarget & {
  tabless?: true
  tabId?: string
  title?: string
}
export type StructuredSessionOpenDeps = {
  locate: (address: string, messageIds: readonly string[]) => Promise<Located>
  /** A sender's lookup that may also open a closed worker's conversation; older hosts lack it. */
  open?: (address: string, messageIds: readonly string[]) => Promise<Located>
  tabs: (target: StructuredSessionOpenTarget) => readonly StructuredSessionOpenTab[]
  refresh: (target: StructuredSessionOpenTarget) => Promise<void>
  activate: (
    tab: StructuredSessionOpenTab,
    target: StructuredSessionOpenTarget
  ) => boolean | Promise<boolean>
  reveal: (
    target: StructuredSessionOpenTarget
  ) => Promise<
    | StructuredSessionRevealTarget
    | StructuredSessionOpenFailure
    | StructuredSessionOpenInventoryRecheck
  >
  current?: () => boolean
}
