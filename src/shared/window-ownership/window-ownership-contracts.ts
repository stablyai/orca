import type { ExecutionHostId } from '../execution-host/execution-host'
import type {
  WindowClaim,
  WindowClaims,
  WindowOwnershipView,
  WorkspaceIdentity
} from './window-claims'

export {
  OWNERSHIP_LAUNCH_AGENT_CHANNEL,
  OWNERSHIP_LAUNCH_AGENT_RESULT_CHANNEL,
  parseOwnershipAgentLaunchAck,
  parseOwnershipAgentLaunchRequest,
  type OwnershipAgentLaunchAck,
  type OwnershipAgentLaunchFailureCode,
  type OwnershipAgentLaunchPayload,
  type OwnershipAgentLaunchRequest,
  type OwnershipAgentLaunchResult,
  type OwnershipAgentLaunchRoute,
  type OwnershipSessionForkLaunchPayload,
  type OwnershipWorkItemDirectLaunchPayload,
  type OwnershipWorktreeCreationLaunchPayload
} from './window-ownership-agent-launch'

export type ClaimCause = 'user' | 'agent'

export type ClaimTarget = { readonly windowKey: string } | 'new-window'

export type ClaimOptions = {
  readonly cause: ClaimCause
  readonly select?: boolean
  readonly bounds?: WindowBoundsRect | null
}

export type ClaimRefusalCode =
  | 'group_unsupported'
  | 'item_not_found'
  | 'workspace_archived'
  | 'folder_project_unsupported'
  | 'invalid_target'
  | 'busy'
  | 'target_failed'
  | 'commit_failed'

export type ClaimResult =
  | { readonly ok: true; readonly windowKey: string }
  | { readonly ok: false; readonly code: ClaimRefusalCode; readonly message?: string }

export type TransferReason =
  | 'claim'
  | 'release'
  | 'window-closed'
  | 'reparent'
  | 'item-gone'
  | 'restore-failed'

export type OwnershipReleaseRequest = {
  readonly transferId: string
  readonly workspaces: readonly WorkspaceIdentity[]
  /** Set for a group transfer: only these groups (or tabs not yet in their own group) of `workspaces` leave. */
  readonly groupIds?: readonly string[]
  readonly tabIds?: readonly string[]
}

export type OwnershipReleaseResponse = {
  readonly transferId: string
  readonly heldInput: Readonly<Record<string, string>>
}

export type OwnershipMovedNotice = {
  readonly workspaces: readonly WorkspaceIdentity[]
  readonly fromWindowKey: string
  readonly toWindowKey: string
  readonly reason: TransferReason
  readonly closedItem?: WindowClaim
  /** Set for a group transfer: the moved tabs, in strip order. */
  readonly tabIds?: readonly string[]
}

export type OwnershipMoveFailedNotice = {
  readonly workspaces: readonly WorkspaceIdentity[]
  readonly targetWindowKey: string
  readonly reason: string
}

export const OWNERSHIP_CREATED_ELSEWHERE_CHANNEL = 'ownership:createdElsewhere'

export type OwnershipCreatedElsewhereNotice = {
  readonly workspace: WorkspaceIdentity
  readonly windowKey: string
}

export type WindowBoundsRect = {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** A single tab popped out of a strip; a whole group is claimed with a GroupWindowClaim. */
export type TabClaimItem = {
  readonly kind: 'tab'
  readonly hostId: ExecutionHostId
  readonly workspaceKey: string
  readonly tabId: string
}

export type ClosedWindowRecord = {
  readonly windowKey?: string
  readonly kind: 'project' | 'workspace' | 'tab'
  readonly claims: readonly WindowClaim[]
  readonly bounds: WindowBoundsRect | null
  /** Tab windows: the tabs it held, in order; its groups may have merged back by reopen time. */
  readonly tabIds?: readonly string[]
}

export type WindowListEntry = {
  readonly windowKey: string
  readonly kind: 'main' | 'project' | 'workspace' | 'tab'
  readonly title: string
  readonly focused: boolean
  readonly claims: readonly WindowClaim[]
  readonly view: WindowOwnershipView
  readonly live: boolean
}

export type WindowOwnershipListResult = {
  readonly windows: readonly WindowListEntry[]
  readonly claims: readonly WindowClaims[]
  readonly ownerByWorkspace: Readonly<Record<string, string>>
}

export type WindowMoveDestination = {
  readonly kind: 'main' | 'project' | 'workspace'
  readonly windowKey: string
  readonly label: string
  readonly action: 'release'
  readonly releaseWindowKey: string
}

export type WindowMoveDestinationsResult = {
  readonly currentOwnerWindowKey: string
  readonly canOpenInNewWindow: boolean
  readonly destinations: readonly WindowMoveDestination[]
}
