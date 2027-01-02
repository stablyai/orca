// Shared host/command/plan notice presentation: desktop translates the copy; mobile renders it directly.

import {
  readAutomaticSwitchMove,
  type AutomaticSwitchMove
} from '../../../agent-session/journal/automatic-switch-note'
import {
  AGENT_SESSION_MOVED_FROM_LEAD,
  AGENT_SESSION_MOVED_FROM_PRESENTATION
} from '../../../agent-session/lifecycle/agent-session-moved-to'
import { isContinuationAskedNote } from '../../../agent-session/lifecycle/stopping/agent-session-restart-continuation'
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
import { readBotOfflineSkillsFrame, type BotOfflineSkillsNotice } from './bot-offline-skills-notice'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../agent-session/journal/agent-session-turn-notice'
import {
  isAgentSessionHostStatusPresentation,
  type AgentSessionHostStatusPresentation
} from '../../../agent-session/view/agent-session-host-status-rows'
import { AGENT_SESSION_ORCA_STOP_PRESENTATION } from '../../../agent-session/lifecycle/stopping/agent-session-orca-stop'
import { NATIVE_CHAT_STOPPED_BEFORE_START_PRESENTATION } from '../pending-sends/native-chat-stopped-before-start'
import { LOOK_AROUND_OFF_NOTE_PRESENTATION } from '../../../bots/look-around/bot-look-around-off-note'
import { AGENT_SESSION_FORKED_FROM_PRESENTATION } from '../../../agent-session/lifecycle/records/agent-session-fork'
import {
  AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
  AGENT_SESSION_MODEL_SWITCHED_PRESENTATION,
  type AgentSessionHarnessSwitchRow
} from '../../../agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { NativeChatBlock, NativeChatTextBlock } from '../../native-chat-types'
import {
  AGENT_SESSION_HOOK_SENT_BACK_PRESENTATION,
  hookSentBackReason
} from '../../../agent-session/journal/agent-session-hook-outcome'
import type { AgentSessionCompactionTokens } from '../../../agent-session/conversation-context/agent-session-compaction'
import {
  readWholeAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../agent-session/failures/agent-session-failure'
import {
  readCodexAutoReviewDenialFrame,
  type CodexAutoReviewDenial
} from '../../../agent-session/requests/approvals/codex-auto-review-denial'
import {
  PI_GOAL_EVENT_PRESENTATION,
  readPiGoalEventFrame,
  type PiGoalEventDetails
} from './pi-goal-event'

export const NATIVE_CHAT_NOTICE_COPY = {
  compaction: 'Context compacted',
  idleCompaction: 'Context compacted while idle',
  contextCleared: 'Context cleared',
  forkedFrom: 'Forked from',
  movedFrom: AGENT_SESSION_MOVED_FROM_LEAD,
  forkedFromUnknown: 'Forked from another chat',
  forkedFromSchedules: 'Scheduled tasks stayed with the original chat.',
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
      /** The source's scheduled tasks were left out of this copy. */
      sourceKeepsSchedules: boolean
    }
  /** The rule after the history a chat brought from another computer. */
  | { kind: 'moved-from'; computer: string }
  /** The quiet rule marking an in-chat switch of agent, or of model on the same agent. */
  | ({
      kind: 'harness-switched'
      /** A model change on the same agent; clients without model endpoints show the row's text. */
      sameAgent: boolean
    } & AgentSessionHarnessSwitchRow)
  /** Laid out in columns, so drawn in monospace. */
  | ({ kind: 'automatic-switch' } & AutomaticSwitchMove)
  | { kind: 'command-output' }
  /** The host's line in the reader's words, drawn faint. */
  | { kind: 'host-status'; presentation: AgentSessionHostStatusPresentation }
  | { kind: 'plan' }
  | { kind: 'model-fallback'; provider: 'claude' | 'codex'; from: string; to: string }
  /** A turn finishing on the account it started on, or a chat that couldn't start on the selected one. */
  | ({ kind: 'account-switch' } & AgentAccountSwitchNotice)
  /** A permission pick that couldn't apply to the running reply and waits for the next message. */
  | ({ kind: 'permission-next-message' } & AgentPermissionNextMessageNotice)
  /** A bot's chat that started without the skills of its offline WSL projects. */
  | ({ kind: 'bot-offline-skills' } & BotOfflineSkillsNotice)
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
  /** A pi-goal extension lifecycle/continuation update, collapsed to one line with full goal details. */
  | { kind: 'pi-goal-event'; event: PiGoalEventDetails | null }
  /** Codex's own configuration or deprecation notice, collapsed behind a summary. */
  | {
      kind: 'codex-notice'
      label: 'configuration' | 'deprecation'
      agent: 'Codex'
      tone: NativeChatNoticeTone
    }
  /** The person's own hook sent the agent back to work. */
  | { kind: 'hook'; reason: string }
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
        block.tone !== undefined ||
        (block.presentation === undefined && isContinuationAskedNote(block.text)))
  )
}

/** `messageId` is the row's journal item id; an Orca automatic-switch move reads from it. */
export function nativeChatNoticeLook(
  block: NativeChatTextBlock,
  messageId?: string
): NativeChatNoticeLook {
  const { presentation } = block
  if (presentation === 'compaction') {
    return { kind: 'compaction', failure: null, ...block.compaction }
  }
  const failure = readWholeAgentSessionFailureFact(block.failure)
  if (failure?.kind === 'compactionFailed' || failure?.kind === 'compactionUnconfirmed') {
    return { kind: 'compaction', failure }
  }
  const hook =
    presentation === AGENT_SESSION_HOOK_SENT_BACK_PRESENTATION
      ? hookSentBackReason(block.text)
      : null
  if (hook) {
    return { kind: 'hook', reason: hook }
  }
  if (presentation === 'context-cleared') {
    return { kind: 'divider', label: 'contextCleared' }
  }
  if (presentation === AGENT_SESSION_MOVED_FROM_PRESENTATION) {
    return {
      kind: 'moved-from',
      computer: afterLead(block.text, NATIVE_CHAT_NOTICE_COPY.movedFrom)
    }
  }
  if (presentation === AGENT_SESSION_FORKED_FROM_PRESENTATION && block.forkedFrom) {
    return {
      kind: 'forked-from',
      sourceSessionId: block.forkedFrom.sessionId,
      sourceName: afterLead(block.text, NATIVE_CHAT_NOTICE_COPY.forkedFrom),
      sourceForked: block.forkedFrom.sourceForked === true,
      sourceMissing: block.forkedFrom.sourceMissing === true,
      sourceKeepsSchedules: block.forkedFrom.sourceKeepsSchedules === true
    }
  }
  if (
    (presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION ||
      presentation === AGENT_SESSION_MODEL_SWITCHED_PRESENTATION) &&
    block.harnessSwitch
  ) {
    const row = block.harnessSwitch
    return { kind: 'harness-switched', ...row, sameAgent: row.fromAgent === row.toAgent }
  }
  const move = readAutomaticSwitchMove(messageId, block.text)
  if (move) {
    return { kind: 'automatic-switch', ...move }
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
  if (presentation === PI_GOAL_EVENT_PRESENTATION) {
    return { kind: 'pi-goal-event', event: readPiGoalEventFrame(block.providerFrame) }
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
    if (isContinuationAskedNote(block.text)) {
      return { kind: 'line', tone: 'notice' }
    }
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
  const offlineSkills =
    presentation === AGENT_SESSION_TURN_NOTICE_PRESENTATION && !block.failure
      ? readBotOfflineSkillsFrame(block.providerFrame)
      : null
  if (offlineSkills) {
    return { kind: 'bot-offline-skills', ...offlineSkills }
  }
  // Declared notification kinds select disclosure; prose and nested failures do not.
  if (presentation === undefined && !block.failure && !block.orcaStop) {
    const frame = block.providerFrame
    const denial = readCodexAutoReviewDenialFrame(frame)
    if (denial) {
      return { kind: 'auto-review-denied', agent: 'Codex', denial }
    }
    if (
      frame?.provider === 'codex' &&
      (frame.kind === 'notification:configWarning' ||
        (frame.kind === 'notification:warning' && isCodexIgnoredHookOptionWarning(block.text)))
    ) {
      return { kind: 'codex-notice', label: 'configuration', agent: 'Codex', tone: 'warning' }
    }
    if (frame?.provider === 'codex' && frame.kind === 'notification:deprecationNotice') {
      return { kind: 'codex-notice', label: 'deprecation', agent: 'Codex', tone: 'notice' }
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

/** Codex reports an ignored hook option as a thread warning, not a configWarning. */
function isCodexIgnoredHookOptionWarning(text: string): boolean {
  return /^ignoring additionalContextLimit for \S+ hook in .+: this event cannot emit additionalContext$/u.test(
    text.trim()
  )
}

/** The host writes "Forked from <name>" or "Moved from <name>"; the name is shown on its own. */
function afterLead(text: string, words: string): string {
  const lead = `${words} `
  return text.startsWith(lead) ? text.slice(lead.length) : text
}
