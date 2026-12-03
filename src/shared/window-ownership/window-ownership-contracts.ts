import type {
  WindowClaim,
  WindowClaims,
  WindowOwnershipView,
  WorkspaceIdentity
} from './window-claims'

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

export type ClosedWindowRecord = {
  readonly kind: 'project' | 'workspace'
  readonly claims: readonly WindowClaim[]
  readonly bounds: WindowBoundsRect | null
}

export type WindowListEntry = {
  readonly windowKey: string
  readonly kind: 'main' | 'project' | 'workspace'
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

export type WindowMoveDestination =
  | {
      readonly kind: 'new-window'
      readonly label: string
      readonly action: 'claim'
      readonly target: 'new-window'
    }
  | {
      readonly kind: 'main' | 'project' | 'workspace'
      readonly windowKey: string
      readonly label: string
      readonly action: 'release'
      readonly releaseWindowKey: string
    }
  | {
      readonly kind: 'project' | 'workspace'
      readonly windowKey: string
      readonly label: string
      readonly action: 'claim'
      readonly target: { readonly windowKey: string }
    }

export type WindowMoveDestinationsResult = {
  readonly currentOwnerWindowKey: string
  readonly canOpenInNewWindow: boolean
  readonly destinations: readonly WindowMoveDestination[]
}
