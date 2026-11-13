// Shared host/command/plan notice presentation: desktop translates the copy; mobile renders it directly.

import { readClaudeModelFallbackFrame } from './claude-model-fallback'
import { readCodexModelRerouteFrame } from './codex-model-reroute'
import {
  readAgentAccountSwitchFrame,
  type AgentAccountSwitchNotice
} from './agent-account-switch-notice'
import {
  readAgentPermissionNextMessageFrame,
  type AgentPermissionNextMessageNotice
} from './agent-permission-next-message-notice'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../agent-session/journal/agent-session-turn-notice'
import {
  isAgentSessionHostStatusPresentation,
  type AgentSessionHostStatusPresentation
} from '../../../agent-session/view/agent-session-host-status-rows'
import { AGENT_SESSION_ORCA_STOP_PRESENTATION } from '../../../agent-session/lifecycle/stopping/agent-session-orca-stop'
import { NATIVE_CHAT_STOPPED_BEFORE_START_PRESENTATION } from '../pending-sends/native-chat-stopped-before-start'
import { LOOK_AROUND_OFF_NOTE_PRESENTATION } from '../../../bots/bot-look-around-off-note'
import { AGENT_SESSION_FORKED_FROM_PRESENTATION } from '../../../agent-session/lifecycle/records/agent-session-fork'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type {
  NativeChatBlock,
  NativeChatMessage,
  NativeChatTextBlock
} from '../../native-chat-types'
import type { AgentSessionCompactionTokens } from '../../../agent-session/conversation-context/agent-session-compaction'
import {
  readProviderRetry,
  readWholeAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../agent-session/failures/agent-session-failure'
import { isProviderRetryRateLimited } from '../../../agent-session/failures/agent-session-provider-retry-words'
import {
  readCodexAutoReviewDenialFrame,
  type CodexAutoReviewDenial
} from '../../../agent-session/requests/approvals/codex-auto-review-denial'

export const NATIVE_CHAT_NOTICE_COPY = {
  compaction: 'Context compacted',
  idleCompaction: 'Context compacted while idle',
  contextCleared: 'Context cleared',
  forkedFrom: 'Forked from',
  forkedFromUnknown: 'Forked from another chat',
  plan: 'Plan'
} as const

export type NativeChatNoticeTone = 'warning' | 'error' | 'notice'

export type NativeChatNoticeLook =
  /** A rule across the chat with its label. */
  | { kind: 'divider'; label: 'contextCleared' }
  /** Where the agent's history was summarized, with the sizes it reported; or the compaction that failed. */
  | ({ kind: 'compaction'; failure: AgentSessionFailureFact | null } & AgentSessionCompactionTokens)
  /** The rule after a fork's inherited history, naming the chat it came from. */
  | {
      kind: 'forked-from'
      sourceSessionId: string
      sourceName: string
      /** The source is itself a fork, so it is named with its mark. */
      sourceForked: boolean
      /** The host has no readable record of the source: nothing to open, no name to show. */
      sourceMissing: boolean
    }
  /** The quiet rule in the transcript marking an in-chat switch from one agent harness to another. */
  | {
      kind: 'harness-switched'
      fromAgent: string
      toAgent: string
      toModel?: string
    }
  /** Laid out in columns, so drawn in monospace. */
  | { kind: 'command-output' }
  /** The host's line in the reader's words, drawn faint. */
  | { kind: 'host-status'; presentation: AgentSessionHostStatusPresentation }
  | { kind: 'plan' }
  | { kind: 'model-fallback'; provider: 'claude' | 'codex'; from: string; to: string }
  /** A turn finishing on the account it started on, or a chat that couldn't start on the selected one. */
  | ({ kind: 'account-switch' } & AgentAccountSwitchNotice)
  /** A permission pick that couldn't apply to the running reply and waits for the next message. */
  | ({ kind: 'permission-next-message' } & AgentPermissionNextMessageNotice)
  /** Faint, as a system row with no notice of its own is. */
  | { kind: 'aside' }
  | {
      kind: 'settled-permission'
      decision: 'approved' | 'safety-review' | 'denied'
      agent: 'Codex' | 'Claude'
      tone: NativeChatNoticeTone
    }
  /** An action the agent's automatic review denied, which the person may approve one retry of. */
  | { kind: 'auto-review-denied'; agent: 'Codex'; denial: CodexAutoReviewDenial }
  /** One summary line that opens the host's own text; counts only when the provider gave both. */
  | {
      kind: 'collapsed-notice'
      label: 'retrying' | 'rate-limited' | 'configuration' | 'deprecation'
      attempt?: number
      maxRetries?: number
    }
  /** A boxed line with its icon when it has a tone; plain text when it has none. */
  | { kind: 'line'; tone: NativeChatNoticeTone | null }

/** An agent's advisor card (OMP): an aside about the work that ends the reply it directly follows. */
export const NATIVE_CHAT_ADVISOR_PRESENTATION = 'advisor'

/** The block a system row draws as its notice. A system row without one, or an advisor card, reads as a faint aside. */
export function nativeChatNoticeBlock(
  blocks: readonly NativeChatBlock[]
): NativeChatTextBlock | undefined {
  return blocks.find(
    (block): block is NativeChatTextBlock =>
      block.type === 'text' &&
      ((block.presentation !== undefined &&
        block.presentation !== NATIVE_CHAT_ADVISOR_PRESENTATION) ||
        block.tone !== undefined)
  )
}

export function nativeChatNoticeLook(block: NativeChatTextBlock): NativeChatNoticeLook {
  const { presentation } = block
  if (presentation === 'compaction') {
    return { kind: 'compaction', failure: null, ...block.compaction }
  }
  const failure = readWholeAgentSessionFailureFact(block.failure)
  if (failure?.kind === 'compactionFailed' || failure?.kind === 'compactionUnconfirmed') {
    return { kind: 'compaction', failure }
  }
  if (presentation === 'context-cleared') {
    return { kind: 'divider', label: 'contextCleared' }
  }
  if (presentation === AGENT_SESSION_FORKED_FROM_PRESENTATION && block.forkedFrom) {
    return {
      kind: 'forked-from',
      sourceSessionId: block.forkedFrom.sessionId,
      sourceName: forkedFromSourceName(block.text),
      sourceForked: block.forkedFrom.sourceForked === true,
      sourceMissing: block.forkedFrom.sourceMissing === true
    }
  }
  if (presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION && block.harnessSwitch) {
    return {
      kind: 'harness-switched',
      fromAgent: block.harnessSwitch.fromAgent,
      toAgent: block.harnessSwitch.toAgent,
      ...(block.harnessSwitch.toModel ? { toModel: block.harnessSwitch.toModel } : {})
    }
  }
  if (presentation === 'command-output') {
    return { kind: 'command-output' }
  }
  if (isAgentSessionHostStatusPresentation(presentation)) {
    return { kind: 'host-status', presentation }
  }
  if (presentation === 'plan-document') {
    return { kind: 'plan' }
  }
  if (
    presentation === NATIVE_CHAT_STOPPED_BEFORE_START_PRESENTATION ||
    presentation === LOOK_AROUND_OFF_NOTE_PRESENTATION
  ) {
    return { kind: 'aside' }
  }
  // Orca stopped the reply, not the agent: stored red for clients that predate it, read as a notice.
  if (presentation === AGENT_SESSION_ORCA_STOP_PRESENTATION) {
    return { kind: 'line', tone: 'notice' }
  }
  if (
    !block.failure &&
    !block.orcaStop &&
    (presentation === undefined || presentation === AGENT_SESSION_TURN_NOTICE_PRESENTATION) &&
    (block.tone === undefined || block.tone === 'notice')
  ) {
    const modelFallback = readClaudeModelFallbackFrame(block.providerFrame)
    if (modelFallback) {
      return { kind: 'model-fallback', provider: 'claude', ...modelFallback }
    }
    const codexReroute = readCodexModelRerouteFrame(block.providerFrame)
    if (codexReroute) {
      return { kind: 'model-fallback', provider: 'codex', ...codexReroute }
    }
  }
  const accountSwitch =
    presentation === AGENT_SESSION_TURN_NOTICE_PRESENTATION && !block.failure
      ? readAgentAccountSwitchFrame(block.providerFrame)
      : null
  if (accountSwitch) {
    return { kind: 'account-switch', ...accountSwitch }
  }
  const permissionNextMessage =
    presentation === AGENT_SESSION_TURN_NOTICE_PRESENTATION && !block.failure
      ? readAgentPermissionNextMessageFrame(block.providerFrame)
      : null
  if (permissionNextMessage) {
    return { kind: 'permission-next-message', ...permissionNextMessage }
  }
  const collapsible = presentation === undefined && !block.orcaStop && block.text.trim() !== ''
  if (collapsible && block.failure?.kind === 'providerRetrying') {
    const retry = readProviderRetry(block.failure.retry)
    return {
      kind: 'collapsed-notice',
      label: isProviderRetryRateLimited(retry) ? 'rate-limited' : 'retrying',
      ...(retry?.attempt && retry.maxRetries
        ? { attempt: retry.attempt, maxRetries: retry.maxRetries }
        : {})
    }
  }
  // Declared notification kinds select disclosure; prose and nested failures do not.
  if (presentation === undefined && !block.failure && !block.orcaStop) {
    const frame = block.providerFrame
    const denial = readCodexAutoReviewDenialFrame(frame)
    if (denial) {
      return { kind: 'auto-review-denied', agent: 'Codex', denial }
    }
    if (collapsible && frame?.provider === 'codex' && block.tone !== 'error') {
      if (frame.kind === 'notification:configWarning') {
        return { kind: 'collapsed-notice', label: 'configuration' }
      }
      if (frame.kind === 'notification:deprecationNotice') {
        return { kind: 'collapsed-notice', label: 'deprecation' }
      }
    }
    if (frame?.provider === 'codex' && frame.kind === 'notification:guardianWarning') {
      // Codex also reports approvals here; its own TUI hides them by this prefix.
      const approved = block.text.startsWith('Automatic approval review approved (')
      return {
        kind: 'settled-permission',
        decision: approved ? 'approved' : 'safety-review',
        agent: 'Codex',
        tone: approved ? 'notice' : 'warning'
      }
    }
    if (frame?.provider === 'claude' && frame.kind === 'message:system:permission_denied') {
      return { kind: 'settled-permission', decision: 'denied', agent: 'Claude', tone: 'error' }
    }
  }
  const { tone } = block
  return {
    kind: 'line',
    tone: tone === 'warning' || tone === 'error' || tone === 'notice' ? tone : null
  }
}

/** Where a notice row's open choice may be stored, newest first: its own id, then its run's earlier retries. */
export function nativeChatNoticeDisclosureKeys(
  message: Pick<NativeChatMessage, 'id' | 'providerRetryRunIds'>
): string[] {
  const ids = message.providerRetryRunIds ?? [message.id]
  return ids.map((_, index) => `notice:${ids[ids.length - 1 - index]}`)
}

/** The host writes "Forked from <name>"; the name is what links to the source. */
function forkedFromSourceName(text: string): string {
  const lead = `${NATIVE_CHAT_NOTICE_COPY.forkedFrom} `
  return text.startsWith(lead) ? text.slice(lead.length) : text
}
