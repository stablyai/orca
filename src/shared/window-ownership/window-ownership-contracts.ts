import type { AgentType } from '../agent-status/contracts/agent-status-types'
import type { ExecutionHostId } from '../execution-host/execution-host'
import type { TerminalInputKind } from '../terminal/input/terminal-input-kind'
import type { TabContentType } from '../workspace-layout/tab-groups/tab-types'
import type { GroupSide } from '../workspace-layout/workspace-layout-command-types'
import type {
  WindowClaim,
  WindowClaims,
  WindowOwnershipView,
  WindowWorkspaceRef,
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
  type OwnershipWorkItemDirectLaunchPayload,
  type OwnershipWorktreeCreationComposerDraft,
  type OwnershipWorktreeCreationLaunchPayload,
  type OwnershipWorktreeCreationPreparePayload,
  type OwnershipWorktreeCreationQueuedChatMessage
} from './window-ownership-agent-launch'

export {
  OWNERSHIP_LIST_NOTES_SEND_TARGETS_CHANNEL,
  OWNERSHIP_NOTES_SEND_TARGETS_REPLY_CHANNEL,
  OWNERSHIP_NOTES_SEND_TARGETS_REQUEST_CHANNEL,
  OWNERSHIP_SEND_NOTES_TO_AGENT_CHANNEL,
  OWNERSHIP_SEND_NOTES_TO_AGENT_REPLY_CHANNEL,
  OWNERSHIP_SEND_NOTES_TO_AGENT_REQUEST_CHANNEL,
  OWNERSHIP_SEND_NOTES_TO_AGENT_SETTLED_CHANNEL,
  parseNotesWorkspaceRef,
  parseOwnershipNotesSendTargetsReply,
  parseOwnershipSendNotesToAgentInput,
  parseOwnershipSendNotesToAgentReply,
  type CrossWindowNotesSendTarget,
  type OwnershipNotesSendTargetsQuery,
  type OwnershipNotesSendTargetsReply,
  type OwnershipSendNotesSettledNotice,
  type OwnershipSendNotesToAgentInput,
  type OwnershipSendNotesToAgentReply,
  type OwnershipSendNotesToAgentRequest,
  type OwnershipSendNotesToAgentResult,
  type WindowLocalNotesSendTarget
} from './window-ownership-notes-send'

export type ClaimCause = 'user' | 'agent'

/** A tab to pop out; main splits it into its own group and claims that group. */
export type TabWindowItem = {
  readonly kind: 'tab'
  readonly hostId: ExecutionHostId
  readonly workspaceKey: string
  readonly tabId: string
}

/** Params of `window.moveTabs`: tabs into an existing window of their own workspace. */
export type WindowMoveTabsRequest = {
  readonly hostId: ExecutionHostId
  readonly workspaceKey: string
  readonly tabIds: readonly string[]
  readonly target: { readonly windowKey: string }
}

export type ClaimTarget = { readonly windowKey: string } | 'new-window'

/** `window.claim`'s item for popping one tab out; never persisted (the window holds its group's claim). */
export type TabClaimItem = {
  readonly kind: 'tab'
  readonly hostId: ExecutionHostId
  readonly workspaceKey: string
  readonly tabId: string
}

/** Tabs of one workspace moved into an existing window of that workspace. */
export type TabsMoveRequest = {
  readonly hostId: ExecutionHostId
  readonly workspaceKey: string
  readonly tabIds: readonly string[]
  readonly target: { readonly windowKey: string }
}

export type WindowDropPoint = { readonly x: number; readonly y: number }

export const OWNERSHIP_DROP_HIGHLIGHT_CHANNEL = 'ownership:dropHighlight'
export const OWNERSHIP_DROP_HIGHLIGHT_CHANGED_CHANNEL = 'ownership:dropHighlightChanged'

/** Names what is dropped; only a window that accepts the drop ever receives it. */
export type WindowDropLabel =
  | { readonly kind: 'name'; readonly name: string }
  | {
      readonly kind: 'count'
      readonly of: 'bots' | 'workspaces' | 'items'
      readonly count: number
    }

export const WINDOW_DROP_LABEL_MAX_CHARS = 40

export type WindowDropHighlight =
  | { readonly state: 'allowed'; readonly label?: WindowDropLabel; readonly rowShown?: true }
  | { readonly state: 'refused'; readonly rowShown?: true }

export type WindowMovePlanAvailability = {
  readonly available: boolean
  /** When true (e.g. an offline bot), releasing back to Main stays enabled while claims disable/refuse. */
  readonly allowReleaseWhenUnavailable?: boolean
  readonly isBotHome?: boolean
}

export type WindowDropHighlightItem = {
  readonly claim: Exclude<WindowClaim, { kind: 'group' }>
  readonly availability?: WindowMovePlanAvailability
}

/** A dragged tab, as the window it is dragged from describes it. */
export type WindowDropTab = {
  readonly hostId: ExecutionHostId
  readonly workspaceKey: string
  /** False for the last tab of a tab window: it is already in a window of its own. */
  readonly canMoveToNewWindow: boolean
  /** Another workspace on its host can take it, so a window showing one is asked where it would land. */
  readonly canChangeWorkspace?: true
}

export const OWNERSHIP_TAB_SPOT_CHANNEL = 'ownership:tabSpot'
export const OWNERSHIP_TAB_SPOT_ASKED_CHANNEL = 'ownership:tabSpotAsked'
export const OWNERSHIP_TAB_SPOT_ANSWER_CHANNEL = 'ownership:tabSpotAnswer'

/** Where a tab dragged out of its workspace lands in another; no group means the one last used there. */
export type TabWorkspaceSpot = WindowWorkspaceRef & {
  readonly groupId?: string
  /** Null for the front of the group; absent for its end. */
  readonly afterTabId?: string | null
  readonly splitSide?: GroupSide
}

/** Asks the window under the pointer, in its own coordinates; null once the tab left it. */
export type TabSpotQuestion = {
  readonly seq: number
  readonly x: number
  readonly y: number
  readonly from: WindowWorkspaceRef
  /** Asked as the tab is let go: a workspace opened for it stays open. */
  readonly dropping?: true
}

export type WindowDropHighlightRequest = {
  readonly x: number
  readonly y: number
  /** Far enough outside for a release on the desktop to open a window; any nearer it goes back. */
  readonly detaches: boolean
  /** Sent on the first outside frame or when dragged items change; omitted on coordinate-only moves. */
  readonly items?: readonly WindowDropHighlightItem[] | WindowDropTab
  /** Sent only alongside `items`. */
  readonly label?: WindowDropLabel
}

export type ClaimOptions = {
  readonly dropPoint?: WindowDropPoint
  readonly cause: ClaimCause
  readonly select?: boolean
  readonly sourceWindowKey?: string
  readonly bounds?: WindowBoundsRect | null
}

export type ClaimRefusalCode =
  | 'group_unsupported'
  | 'item_not_found'
  /** The item's paired server predates remote window moves; only updating that server helps. */
  | 'host_outdated'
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
  /** `workspaces` were removed and the window closes with them: the window that offers its unsaved text instead. */
  readonly unsavedTextTo?: string
}

export type HeldPtyInputSegment = {
  readonly data: string
  readonly inputKind: TerminalInputKind
  /** Present when the caller awaits real write acceptance from main. */
  readonly ackId?: string
}

export const OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL = 'ownership:heldInputSettled'

export type OwnershipHeldInputSettledNotice = {
  readonly ackId: string
  readonly accepted: boolean
}

export type OwnershipReleaseResponse = {
  readonly transferId: string
  readonly heldInput: Readonly<Record<string, readonly HeldPtyInputSegment[]>>
  /** Set when the source renderer could not finish flushing drafts within budget or a flush failed. */
  readonly flushIncomplete?: boolean
}

export type OwnershipMovedNotice = {
  readonly workspaces: readonly WorkspaceIdentity[]
  readonly fromWindowKey: string
  readonly toWindowKey: string
  readonly reason: TransferReason
  /** Set for a group transfer: the moved tabs, in strip order. */
  readonly tabIds?: readonly string[]
}

export type OwnershipMoveFailedNotice = {
  readonly workspaces: readonly WorkspaceIdentity[]
  readonly targetWindowKey: string
  readonly reason: string
}

export { OWNERSHIP_CREATED_ELSEWHERE_CHANNEL } from './window-ownership-channels'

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

export type WindowListEntry = {
  readonly windowKey: string
  readonly kind: 'main' | 'project' | 'bot' | 'workspace' | 'tab'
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
      readonly kind: 'main' | 'project' | 'bot' | 'workspace'
      readonly windowKey: string
      readonly label: string
      /** Names segment before `overflowLabel` so narrow submenus truncate only names, never the count. */
      readonly namesLabel?: string
      readonly overflowLabel?: string
      readonly action: 'release'
      readonly releaseWindowKey: string
      readonly disabled?: boolean
    }
  | {
      readonly kind: 'project' | 'bot' | 'workspace'
      readonly windowKey: string
      readonly label: string
      readonly namesLabel?: string
      readonly overflowLabel?: string
      readonly action: 'claim'
      readonly disabled?: boolean
    }

export type WindowMoveDestinationsResult = {
  readonly currentOwnerWindowKey: string
  readonly canOpenInNewWindow: boolean
  readonly destinations: readonly WindowMoveDestination[]
}

export type WindowMoveRefusalReason =
  | 'unsupported_item'
  | 'unavailable'
  | 'not_owned_by_source'
  | 'already_sole_claim'
  | 'same_window'
  | 'incompatible_target'

export type WindowMoveAction =
  | { readonly action: 'claim'; readonly targetWindowKey: string }
  | {
      readonly action: 'release'
      readonly releaseWindowKey: string
      readonly landingWindowKey: string
    }
  | { readonly action: 'new-window' }
  | { readonly action: 'refuse'; readonly reason: WindowMoveRefusalReason }

/** Cross-window tab overview entry for Cmd+J: a tab of a split workspace drawn by another window. */
export type OtherWindowTabOverview = {
  readonly windowKey: string
  /** Set by the window process; false once its renderer crashed. Tabs no window claims name the main window even while it is closed. */
  readonly isWindowOpen?: boolean
  readonly hostId: ExecutionHostId
  readonly workspaceKey: string
  readonly tabId: string
  readonly entityId: string
  readonly groupId: string
  readonly contentType: TabContentType
  readonly title: string
  readonly secondaryText?: string
  readonly filePath?: string
  /** The host of `filePath`; absent when unknown. */
  readonly fileHostId?: ExecutionHostId
  readonly url?: string
  readonly faviconUrl?: string | null
  readonly pageId?: string
  readonly agentSessionAgent?: AgentType
  readonly isDirty?: boolean
  readonly lastFocusedAt?: number
  readonly createdAt: number
}
