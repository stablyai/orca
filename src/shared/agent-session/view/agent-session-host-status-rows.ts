// Keep English text for legacy clients and presentation keys for translated host status rows.

import type { AgentJournalPlainStatusItem } from '../journal/agent-session-journal-types'

/** The first `agy` without the problem `antigravity-outdated` names. */
export const ANTIGRAVITY_OUTDATED_BELOW = '1.5.15'

export const AGENT_SESSION_HOST_STATUS_COPY = {
  /** A repair skipped rows it could not read. */
  'history-repaired': "Part of this chat's history couldn't be loaded.",
  /** In place of an item too large for any history page. */
  'history-item-too-large': 'This part of the chat was too large to show.',
  /** Before turns the agent's own history has that were made outside this chat. */
  'continued-outside': 'Continued outside this chat.',
  /** The same, when replies above were dropped from the agent's history elsewhere. */
  'continued-outside-rewound':
    "Continued outside this chat. Earlier replies above are no longer in this conversation's history.",
  /** A Home Chat whose own turn started a new one, so its last reply was cut as asked. */
  'continued-in-new-home': 'Continued in a new Home Chat.',
  /** An `agy` that can lose a background subagent to the idle stop. */
  'antigravity-outdated':
    'Your Antigravity CLI is older than 1.5.15. A background subagent can be stopped when this chat goes idle, and a finished background command may not show until your next message. Run "agy update", then start a new chat.',
  /** A DSH session saved with stricter settings than the chat's Full access. */
  'dsh-sandbox-kept':
    'This chat was saved with the DeepSeek Harness sandbox on, so commands and file changes start in the sandbox. With Full access, Orca automatically approves requests to run outside it. To work without the sandbox, start a new chat.'
} as const

export type AgentSessionHostStatusPresentation = keyof typeof AGENT_SESSION_HOST_STATUS_COPY

export function agentSessionHostStatusBody(
  presentation: AgentSessionHostStatusPresentation
): AgentJournalPlainStatusItem {
  return { kind: 'status', text: AGENT_SESSION_HOST_STATUS_COPY[presentation], presentation }
}

export function isAgentSessionHostStatusPresentation(
  presentation: string | undefined
): presentation is AgentSessionHostStatusPresentation {
  return presentation !== undefined && Object.hasOwn(AGENT_SESSION_HOST_STATUS_COPY, presentation)
}
