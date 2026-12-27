import { structuredAgentSessionHostTabId } from '../agent-session/view/structured-agent-session-host-tab-id'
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
import {
  adoptsCliConversations,
  type CliConversationRowAgent
} from '../agent-session/view/structured-agent-cli-conversation-adoption'
import { isNonEmptyString, parseExactHostId } from './window-claim-codec'
import { isPlainRecord } from '../validation/plain-record'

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
  readonly requestedSurface?: 'chat' | 'terminal'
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
  readonly hasPendingChatInput?: boolean
  readonly stagedAttachmentPaths?: readonly string[]
  readonly composerDraft?: OwnershipWorktreeCreationComposerDraft
  readonly queuedChatMessages?: readonly OwnershipWorktreeCreationQueuedChatMessage[]
  readonly inputStagedAttachmentPaths?: readonly string[]
  readonly ephemeralVmRecipe?: boolean
  readonly isPairedHost?: boolean
}

export type OwnershipWorktreeCreationPreparePayload = {
  readonly kind: 'worktree-creation-prepare'
  readonly creationId: string
  readonly repoId: string
}

export type ForegroundAgentAction =
  | { action: 'fix-checks'; repoId: string; basePrompt: string }
  | { action: 'resume'; agent: CliConversationRowAgent; sessionId: string }
  | { action: 'view-worker'; sessionId: string; review?: true }
  | { action: 'view-run'; sessionId: string; environmentId: string | null }

export type OwnershipAgentLaunchPayload =
  | ({ kind: 'foreground' } & ForegroundAgentAction)
  | OwnershipWorkItemDirectLaunchPayload
  | OwnershipSessionForkLaunchPayload
  | OwnershipWorktreeCreationPreparePayload
  | OwnershipWorktreeCreationLaunchPayload

export type OwnershipAgentLaunchRequest = {
  readonly requestId: string
  readonly workspace: WindowWorkspaceRef
  readonly payload: OwnershipAgentLaunchPayload
}

export const REVIEW_OPEN_TIMEOUT_MS = 30_000

/** The reviewed chat can live in a tab window even while its workspace stays in the main window. */
export function workerReviewTabId({ payload }: OwnershipAgentLaunchRequest): string | undefined {
  return payload.kind === 'foreground' && payload.action === 'view-worker' && payload.review
    ? structuredAgentSessionHostTabId(payload.sessionId)
    : undefined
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
  if (!isPlainRecord(payload)) {
    return false
  }
  if (payload.kind === 'foreground') {
    if (!parseExactHostId(workspace.hostId)) {
      return false
    }
    switch (payload.action) {
      case 'fix-checks':
        return isNonEmptyString(payload.repoId) && isNonEmptyString(payload.basePrompt)
      case 'resume':
        return adoptsCliConversations(payload.agent) && isNonEmptyString(payload.sessionId)
      case 'view-worker':
        return (
          workspace.hostId === 'local' &&
          isNonEmptyString(payload.sessionId) &&
          (payload.review === undefined || payload.review === true)
        )
      case 'view-run':
        return (
          isNonEmptyString(payload.sessionId) &&
          (payload.environmentId === null || isNonEmptyString(payload.environmentId))
        )
      default:
        return false
    }
  }
  if (!isNonEmptyString(payload.repoId)) {
    return false
  }
  const kind = payload.kind
  return (
    kind === 'work-item-direct' ||
    kind === 'session-fork' ||
    kind === 'worktree-creation-prepare' ||
    kind === 'worktree-creation'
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
