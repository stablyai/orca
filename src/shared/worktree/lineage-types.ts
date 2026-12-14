import type { WorkspaceKey } from '../workspace/identity/workspace-scope'

export type WorktreeLineageOrigin = 'orchestration' | 'cli' | 'manual'
export type WorktreeLineageCaptureConfidence = 'explicit' | 'inferred'
export type WorktreeLineageCaptureSource =
  | 'explicit-cli-flag'
  | 'env-workspace'
  | 'cwd-context'
  | 'terminal-context'
  | 'orchestration-context'
  | 'active-workspace'
  | 'manual-action'
  /** A workspace moved under a bot's home: the bot's task, not part of a folder's work. */
  | 'bot-hand-over'

/** The caller's own context that implied a parent for a create on another machine. */
export type CrossStoreInferredSource = Extract<
  WorktreeLineageCaptureSource,
  'env-workspace' | 'terminal-context' | 'cwd-context' | 'orchestration-context'
>

export function isCrossStoreInferredSource(
  source: WorktreeLineageCaptureSource
): source is CrossStoreInferredSource {
  return (
    source === 'env-workspace' ||
    source === 'terminal-context' ||
    source === 'cwd-context' ||
    source === 'orchestration-context'
  )
}

export type WorktreeLineageCapture = {
  source: WorktreeLineageCaptureSource
  confidence: WorktreeLineageCaptureConfidence
}

export type WorktreeLineage = {
  worktreeId: string
  worktreeInstanceId: string
  parentWorktreeId: string
  parentWorktreeInstanceId: string
  origin: WorktreeLineageOrigin
  capture: WorktreeLineageCapture
  orchestrationRunId?: string
  taskId?: string
  coordinatorHandle?: string
  createdByTerminalHandle?: string
  createdAt: number
}

export type WorkspaceLineage = {
  childWorkspaceKey: WorkspaceKey
  childInstanceId?: string | null
  /** Omitted for top-level worker records that carry task provenance without a parent link. */
  parentWorkspaceKey?: WorkspaceKey
  parentInstanceId?: string | null
  origin: WorktreeLineageOrigin
  capture: WorktreeLineageCapture
  taskId?: string
  orchestrationRunId?: string
  coordinatorHandle?: string
  createdByTerminalHandle?: string
  createdAt: number
}

/** The parts of a workspace record (list 2) a reader needs to place the child under its parent. */
export type WorkspaceLineageEdge = {
  parentWorkspaceKey: WorkspaceKey
  parentInstanceId?: string | null
  childInstanceId?: string | null
}

/** A parent saved in another Orca store; `instanceId` is identity, `workspaceKey` only a hint. */
export type CrossStoreParentRef = {
  /** The parent store's installationId (host-installation.json). */
  installationId: string
  workspaceKey: WorkspaceKey
  instanceId: string
  /** Set when the parent on its own store is a bot home or sits beneath one. */
  botOwned?: true
}

/** Owned by the child's store; maintenance acts on it only through the child. */
export type CrossStoreWorkspaceLineage = {
  childWorkspaceKey: WorkspaceKey
  childInstanceId: string
  parent: CrossStoreParentRef
  origin: WorktreeLineageOrigin
  capture: WorktreeLineageCapture
  taskId?: string
  orchestrationRunId?: string
  coordinatorHandle?: string
  createdByTerminalHandle?: string
  createdAt: number
}

export type WorktreeLineageWarningCode =
  | 'LINEAGE_PARENT_CONTEXT_MISSING'
  | 'LINEAGE_PARENT_CONTEXT_CONFLICT'
  | 'LINEAGE_PARENT_INSTANCE_STALE'

export type WorktreeLineageWarning = {
  code: WorktreeLineageWarningCode
  message: string
  details?: Record<string, unknown>
}
