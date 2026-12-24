import {
  type StructuredAttentionRead,
  type StructuredAttentionOrigin,
  isStructuredAttentionRead
} from '../agent-session/view/agent-session-attention'
import {
  isAgentSessionExecutionLocation,
  type AgentSessionExecutionLocation
} from '../agent-session/lifecycle/agent-session-record'
import type { AgentStatusState, AgentType } from '../agent-status/contracts/agent-status-types'
import type { AgentSessionFailureFact } from '../agent-session/failures/agent-session-failure'
import type { AgentTurnOutcome } from '../agent-status/lifecycle/agent-turn-outcome'
import {
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import type { NotificationSourceId } from './notification-source'

export type NotificationSettings = {
  enabled: boolean
  /** An agent finished its turn; permission and question prompts use agentNeedsInput. */
  agentTaskComplete: boolean
  agentNeedsInput: boolean
  terminalBell: boolean
  suppressWhenFocused: boolean
  customSoundId:
    | 'system'
    | 'none'
    | 'two-tone'
    | 'bong'
    | 'thump'
    | 'blip'
    | 'sonar'
    | 'blop'
    | 'ding'
    | 'clack'
    | 'beep'
    | 'custom'
  customSoundPath: string | null
  customSoundVolume: number
  /** Desktop opt-outs stored only on this client, per configured source and work reached through it; new sources notify. */
  mutedNotificationSourceIds: NotificationSourceId[]
  mutedNotificationProjectKeys: string[]
  /** Off silences every notification from a workspace the sidebar's Filters switches hide. Local only. */
  notifyHiddenWorkspaces: boolean
  /** macOS Dock unread-workspace count. Local only. */
  dockUnreadBadge: boolean
}

/** The switches a host applies to its own phone pushes; sounds and per-source mutes stay with each client. */
export type HostNotificationSettings = Pick<
  NotificationSettings,
  'enabled' | 'agentTaskComplete' | 'agentNeedsInput' | 'terminalBell'
>

export function usesCustomNotificationSound(soundId: string | null | undefined): boolean {
  return !!soundId && soundId !== 'system' && soundId !== 'none'
}

export function getEffectiveNotificationSoundId(
  settings: Pick<NotificationSettings, 'customSoundId' | 'customSoundPath'>
): NotificationSettings['customSoundId'] {
  return settings.customSoundId ?? (settings.customSoundPath ? 'custom' : 'system')
}

export function toNotificationProjectKeyForParts(
  repoId: string,
  executionHostId: ExecutionHostId,
  nestedSshTargetId?: string | null
): string {
  const hostId = canonicalExecutionHostId(executionHostId) ?? executionHostId
  const nested = hostId.startsWith('runtime:') ? nestedSshTargetId?.trim() : null
  return nested ? `${hostId}\0${toSshExecutionHostId(nested)}\0${repoId}` : `${hostId}\0${repoId}`
}

export function toNotificationProjectKey(repo: {
  id: string
  connectionId?: string | null
  executionHostId?: ExecutionHostId | null
}): string {
  const hostId = getRepoExecutionHostId(repo)
  return toNotificationProjectKeyForParts(
    repo.id,
    hostId,
    hostId.startsWith('runtime:') ? getRepoSshConnectionId(repo) : null
  )
}

export function normalizeMutedNotificationProjectKeys(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const normalized = new Set<string>()
  for (const entry of raw) {
    if (typeof entry !== 'string') {
      continue
    }
    const [rawHost, second, third] = entry.split('\0')
    const hostId = canonicalExecutionHostId(rawHost)
    if (!hostId || !second) {
      continue
    }
    if (third === undefined) {
      normalized.add(`${hostId}\0${second}`)
    } else if (
      hostId.startsWith('runtime:') &&
      third &&
      !entry.includes('\0', rawHost.length + second.length + 2)
    ) {
      const nestedHostId = canonicalExecutionHostId(second)
      if (nestedHostId?.startsWith('ssh:')) {
        normalized.add(`${hostId}\0${nestedHostId}\0${third}`)
      }
    }
  }
  return [...normalized]
}

/** Main asks the trusted renderer to play a sound it muted a banner for. */
export { NOTIFICATION_PLAY_SOUND_REQUESTED_CHANNEL } from './notification-channels'

export type NotificationEventSource = 'agent-task-complete' | 'terminal-bell' | 'test'

export type StructuredNotificationRead = StructuredAttentionRead & {
  paneKey: string
  executionHost?: NotificationDispatchRequest['executionHost']
  /** `explicit`: the user marked the chat read; absent for an on-screen view. */
  intent?: 'explicit'
}

export type NotificationAttentionAcknowledgement = {
  worktree?: AgentSessionExecutionLocation
  reads: (StructuredAttentionRead & { paneKey?: string })[]
}

export function isNotificationAttentionAcknowledgement(
  value: unknown
): value is NotificationAttentionAcknowledgement {
  return (
    !!value &&
    typeof value === 'object' &&
    'reads' in value &&
    Array.isArray(value.reads) &&
    value.reads.every(
      (read) =>
        isStructuredAttentionRead(read) &&
        (!('paneKey' in read) || typeof read.paneKey === 'string')
    ) &&
    (!('worktree' in value) || isAgentSessionExecutionLocation(value.worktree))
  )
}

export type NotificationDispatchRequest = {
  source: NotificationEventSource
  notificationId?: string
  /** Why: useful for fast native failures, but macOS can still drop notifications after 'show'. */
  requireDisplayConfirmation?: boolean
  worktreeId?: string
  /** Null means routing did not establish the physical workspace host. */
  workspaceExecutionHostId?: ExecutionHostId | null
  /** Configured notification source; independent of physical execution location. */
  notificationSourceId?: NotificationSourceId
  notificationProjectKey?: string
  /** The server the workspace runs on, so a paired phone opens it there; absent for this desktop's own work. */
  executionHost?: `runtime:${string}`
  /** Stable `${tabId}:${leafId}` terminal pane key for click-to-focus routing. */
  paneKey?: string
  repoLabel?: string
  worktreeLabel?: string
  /** Legacy senders may still provide this; project labels are now always shown. */
  hasMultipleActiveRepos?: boolean
  terminalTitle?: string
  isActiveWorktree?: boolean
  agentType?: AgentType
  agentState?: AgentStatusState
  /** Hook time shared by the host and mirrors for this turn end or request for input. */
  agentAttentionAt?: number
  agentPrompt?: string
  agentToolName?: string
  agentToolInput?: string
  /** What a blocked or waiting hook row says it waits on; its body names this before any prose. */
  agentPendingPrompt?: { question: string } | { approval: true }
  agentLastAssistantMessage?: string
  /** The chat answers a Slack thread, so its reply is written in Slack's markup. */
  agentRepliesInSlack?: true
  /** The chat belongs to a bot, whose quiet NO_REPLY marker is never shown in notifications. */
  agentBotSession?: true
  /** The verdict on the turn this notification reports, which picks its wording. */
  agentTurnOutcome?: AgentTurnOutcome
  /** Why a failed turn failed, typed: its body says so instead of the last message. */
  agentFailure?: AgentSessionFailureFact
  /** Click-routing lane; absence means terminal, preserving pre-structured-chat senders. */
  surface?: 'terminal' | 'agent-session'
  /** Producer-owned once-only news identity bypasses workspace burst dedupe so distinct events survive. */
  attentionKey?: string
  structuredOrigin?: StructuredAttentionOrigin
  /** The execution host already pushed this to its paired phones, so main must not fan it out again. */
  mobileDeliveredByHost?: boolean
  /** A prompt the user has on screen: with suppressWhenFocused off it still alerts until answered. */
  viewedPrompt?: true
}

export type NotificationDispatchResult = {
  delivered: boolean
  /** Why delivery was skipped (set when delivered is false); 'blocked-by-system' = macOS would silently swallow it. */
  reason?:
    | 'disabled'
    | 'source-disabled'
    | 'host-muted'
    | 'project-muted'
    | 'suppressed-focus'
    | 'cooldown'
    | 'not-supported'
    | 'not-displayed'
    | 'blocked-by-system'
    | 'invalid-request'
    | 'already-read'
    | 'quiet-bot-reply'
}

export type NotificationDismissResult = {
  dismissed: number
}

export type NotificationSoundResult = {
  played: boolean
  reason?:
    | 'missing-path'
    | 'invalid-path'
    | 'unsupported-type'
    | 'too-large'
    | 'read-failed'
    | 'playback-failed'
    | 'deduped'
    | 'focus-active'
}

export type NotificationSoundDataResult =
  | {
      ok: true
      data: Uint8Array
      mimeType: string
      path: string
    }
  | {
      ok: false
      reason: Exclude<NotificationSoundResult['reason'], 'playback-failed' | 'focus-active'>
    }

export type NotificationSoundPathResult =
  | { ok: true; path: string }
  | {
      ok: false
      reason: 'missing-path' | 'invalid-path' | 'unsupported-type' | 'focus-active'
    }

export type NotificationPermissionStatusResult = {
  supported: boolean
  platform: NodeJS.Platform
  requested: boolean
}

/** macOS permission from authoritative native UNUserNotificationCenter, otherwise weaker delivery probing; awaiting-decision means unanswered dialog. */
export type NotificationDeliveryProbeResult = {
  state: 'delivered' | 'blocked' | 'awaiting-decision' | 'unsupported'
  /** True when the state comes from the native authorization readout (vs. the delivery-probe fallback). */
  authoritative: boolean
}
