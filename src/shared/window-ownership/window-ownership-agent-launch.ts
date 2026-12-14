import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import type { AgentLaunchInputViews } from '../agent-launch/choices/agent-launch-choices'
import type { AgentStartupPlan } from '../agent-launch/startup/tui-agent-startup'
import type { AgentJournalSkillRef } from '../agent-session/journal/agent-session-journal-types'
import type { ExecutionHostId } from '../execution-host/execution-host'
import type { LaunchSource } from '../telemetry/schemas/telemetry-property-schemas'
import type { EventProps } from '../telemetry/telemetry-event-classification'
import type {
  WorktreeDefaultTabsLaunch,
  WorktreeSetupLaunch
} from '../worktree/creation/launch-types'
import type { WindowWorkspaceRef } from './window-claims'

export const OWNERSHIP_LAUNCH_AGENT_CHANNEL = 'ownership:launchAgent'
export const OWNERSHIP_LAUNCH_AGENT_RESULT_CHANNEL = 'ownership:launchAgentResult'

export type OwnershipAgentLaunchRoute = 'structured-native-chat' | 'terminal-tui'

export type OwnershipWorkItemDirectLaunchPayload = {
  readonly kind: 'work-item-direct'
  readonly repoId: string
  readonly agent: TuiAgent
  readonly route: OwnershipAgentLaunchRoute
  readonly prompt: string
  readonly promptDelivery: 'draft' | 'submit-after-ready'
  readonly launchSource: LaunchSource
  readonly setup?: WorktreeSetupLaunch
  readonly defaultTabs?: WorktreeDefaultTabsLaunch
  readonly requestedSurface?: 'chat' | 'terminal'
  readonly executionHostId?: ExecutionHostId
  readonly launchOptions?: Readonly<Record<string, string>>
  readonly chatLaunchOptions?: Readonly<Record<string, string>>
  readonly agentArgs?: string | null
  readonly actionAgentArgs?: string
  readonly sessionOptions?: Readonly<Record<string, string>>
  readonly sessionOptionsYieldToAgentArgs?: true
  readonly launchPlatform?: NodeJS.Platform
  readonly startupPlan?: AgentStartupPlan | null
  readonly draftLaunchedNatively?: boolean
  readonly isEnvironmentTarget?: boolean
}

export type OwnershipSessionForkLaunchPayload = {
  readonly kind: 'session-fork'
  readonly repoId: string
  readonly agent: TuiAgent
  readonly prompt: string
  readonly launchPlatform?: NodeJS.Platform
}

export type OwnershipWorktreeCreationComposerDraftImage = {
  readonly id: string
  readonly path: string
  readonly connectionId?: string
  readonly unavailableName?: string
}

export type OwnershipWorktreeCreationComposerDraft = {
  readonly text: string
  readonly pastedTextFiles?: Readonly<Record<string, string>>
  readonly images?: readonly OwnershipWorktreeCreationComposerDraftImage[]
}

export type OwnershipWorktreeCreationQueuedChatMessage = {
  readonly id: string
  readonly text: string
  readonly attachments?: readonly OwnershipWorktreeCreationComposerDraftImage[]
  readonly skills?: readonly AgentJournalSkillRef[]
}

export type OwnershipWorktreeCreationLaunchPayload = {
  readonly kind: 'worktree-creation'
  readonly creationId: string
  readonly repoId: string
  readonly agent: TuiAgent | null
  readonly agentLaunchRoute?: OwnershipAgentLaunchRoute
  readonly structuredLaunch: boolean
  readonly setup?: WorktreeSetupLaunch
  readonly issueCommand?: { readonly command: string; readonly env?: Record<string, string> }
  readonly defaultTabs?: WorktreeDefaultTabsLaunch
  readonly setupOnly?: boolean
  readonly startupPlan?: AgentStartupPlan | null
  readonly launchToken?: string
  readonly quickPrompt: string
  readonly launchDraftPrompt?: string
  readonly promptDelivery?: 'draft' | 'auto-submit'
  readonly quickTelemetry?: EventProps<'agent_started'> | null
  readonly launchInputs?: AgentLaunchInputViews
  readonly heldChatAttachments?: readonly {
    readonly id?: string
    readonly path: string
    readonly connectionId?: string
  }[]
  readonly heldChatSkills?: readonly AgentJournalSkillRef[]
  readonly queuedChatMessages?: readonly OwnershipWorktreeCreationQueuedChatMessage[]
  readonly composerDraft?: OwnershipWorktreeCreationComposerDraft
  readonly stagedAttachmentPaths?: readonly string[]
  readonly ephemeralVmRecipe?: boolean
  readonly isPairedHost?: boolean
}

export type OwnershipWorktreeCreationInputSyncPayload = {
  readonly kind: 'worktree-creation-input-sync'
  readonly creationId: string
  readonly repoId: string
  readonly composerDraftChanged: boolean
  readonly composerDraft?: OwnershipWorktreeCreationComposerDraft
  readonly newMessages?: readonly OwnershipWorktreeCreationQueuedChatMessage[]
  readonly stagedAttachmentPaths?: readonly string[]
}

export type OwnershipAgentLaunchPayload =
  | OwnershipWorkItemDirectLaunchPayload
  | OwnershipSessionForkLaunchPayload
  | OwnershipWorktreeCreationLaunchPayload
  | OwnershipWorktreeCreationInputSyncPayload

export type OwnershipAgentLaunchRequest = {
  readonly requestId: string
  readonly workspace: WindowWorkspaceRef
  readonly payload: OwnershipAgentLaunchPayload
}

export type OwnershipAgentLaunchFailureCode =
  | 'invalid_request'
  | 'owner_unavailable'
  | 'window_closed'
  | 'not_owner'
  | 'timeout'
  | 'launch_failed'

export type OwnershipAgentLaunchResult =
  | {
      readonly ok: true
      readonly windowKey: string
      readonly alreadyHandled?: boolean
    }
  | {
      readonly ok: false
      readonly code: OwnershipAgentLaunchFailureCode
      readonly windowKey?: string
      readonly message?: string
    }

export type OwnershipAgentLaunchAck =
  | {
      readonly requestId: string
      readonly ok: true
      readonly alreadyHandled?: boolean
    }
  | {
      readonly requestId: string
      readonly ok: false
      readonly code: 'not_owner' | 'launch_failed'
      readonly message?: string
    }

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isOwnershipAgentLaunchRequest(raw: unknown): raw is OwnershipAgentLaunchRequest {
  if (!isPlainRecord(raw)) {
    return false
  }
  const { requestId, workspace, payload } = raw
  if (typeof requestId !== 'string' || requestId.length === 0) {
    return false
  }
  if (
    !isPlainRecord(workspace) ||
    typeof workspace.hostId !== 'string' ||
    workspace.hostId.length === 0 ||
    typeof workspace.workspaceKey !== 'string' ||
    workspace.workspaceKey.length === 0
  ) {
    return false
  }
  if (
    !isPlainRecord(payload) ||
    typeof payload.repoId !== 'string' ||
    payload.repoId.length === 0
  ) {
    return false
  }
  const kind = payload.kind
  return (
    kind === 'work-item-direct' ||
    kind === 'session-fork' ||
    kind === 'worktree-creation' ||
    kind === 'worktree-creation-input-sync'
  )
}

export function parseOwnershipAgentLaunchRequest(raw: unknown): OwnershipAgentLaunchRequest | null {
  return isOwnershipAgentLaunchRequest(raw) ? raw : null
}

export function parseOwnershipAgentLaunchAck(raw: unknown): OwnershipAgentLaunchAck | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const { requestId, ok } = raw
  if (typeof requestId !== 'string' || requestId.length === 0 || typeof ok !== 'boolean') {
    return null
  }
  if (ok) {
    return {
      requestId,
      ok: true,
      ...(raw.alreadyHandled === true ? { alreadyHandled: true } : {})
    }
  }
  const code = raw.code
  if (code !== 'not_owner' && code !== 'launch_failed') {
    return null
  }
  return {
    requestId,
    ok: false,
    code,
    ...(typeof raw.message === 'string' && raw.message.length > 0 ? { message: raw.message } : {})
  }
}
