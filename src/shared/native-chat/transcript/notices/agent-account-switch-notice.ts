// The notes about a chat's saved account, where an agent's saved accounts share one login: a chat
// still running a turn when the account was switched finishes that turn on the account it started
// on, and the next message starts on the selected one; a chat that couldn't start on the selected
// account says why.

import type { NativeChatTextBlock } from '../../native-chat-types'

export const AGENT_ACCOUNT_SWITCH_FRAME_KIND = 'notice:account-switch'
export const AGENT_ACCOUNT_SWITCH_COPY =
  'Finishing this turn on {{from}}. Your next message uses {{to}}.'
export const AGENT_ACCOUNT_NOT_MOVED_COPY = "Couldn't move this chat to {{to}}: {{reason}}"
/** Sentences for an account with no label, by catalog key suffix. */
export const AGENT_ACCOUNT_UNKNOWN_COPY = {
  accountSwitchFromUnknown:
    'Finishing this turn on the previous account. Your next message uses {{to}}.',
  accountSwitchToUnknown:
    'Finishing this turn on {{from}}. Your next message uses the selected account.',
  accountSwitchBothUnknown:
    'Finishing this turn on the previous account. Your next message uses the selected account.',
  accountNotMovedToUnknown: "Couldn't move this chat to the selected account: {{reason}}"
}
export type AgentAccountUnknownCopy = keyof typeof AGENT_ACCOUNT_UNKNOWN_COPY
const MAX_ACCOUNT_LABEL_CHARS = 320
const MAX_REASON_CHARS = 1_000
// i18next leaves placeholders past this many raw.
const MAX_PLACEHOLDERS = 1_000

/** `fromUnknown`/`toUnknown`: that account has no label, and `from`/`to` holds English for it. */
export type AgentAccountSwitchNotice =
  | { from: string; to: string; fromUnknown?: true; toUnknown?: true }
  | { to: string; reason: string; toUnknown?: true }

function label(value: unknown, max = MAX_ACCOUNT_LABEL_CHARS): string | null {
  const text = typeof value === 'string' ? value.trim() : ''
  return text && text.length <= max ? text : null
}

export function readAgentAccountSwitchFrame(
  frame: NativeChatTextBlock['providerFrame']
): AgentAccountSwitchNotice | null {
  if (frame?.provider !== 'orca' || frame.kind !== AGENT_ACCOUNT_SWITCH_FRAME_KIND) {
    return null
  }
  if (frame.payload.truncated) {
    return null
  }
  try {
    const value: unknown = JSON.parse(frame.payload.head)
    if (typeof value !== 'object' || value === null) {
      return null
    }
    const to = label('to' in value ? value.to : null)
    const toUnknown = 'toUnknown' in value &&
      value.toUnknown === true && { toUnknown: true as const }
    const reason = label('reason' in value ? value.reason : null, MAX_REASON_CHARS)
    if (to && reason) {
      return { to, reason, ...toUnknown }
    }
    const from = label('from' in value ? value.from : null)
    const fromUnknown = 'fromUnknown' in value &&
      value.fromUnknown === true && { fromUnknown: true as const }
    return from && to ? { from, to, ...fromUnknown, ...toUnknown } : null
  } catch {
    return null
  }
}

/** The sentence clients that predate the notice print. */
export function agentAccountSwitchText(notice: AgentAccountSwitchNotice): string {
  return 'reason' in notice
    ? AGENT_ACCOUNT_NOT_MOVED_COPY.replace('{{to}}', () => notice.to).replace(
        '{{reason}}',
        () => notice.reason
      )
    : AGENT_ACCOUNT_SWITCH_COPY.replace('{{from}}', () => notice.from).replace(
        '{{to}}',
        () => notice.to
      )
}

export function agentAccountUnknownCopy(
  notice: AgentAccountSwitchNotice
): AgentAccountUnknownCopy | null {
  if ('reason' in notice) {
    return notice.toUnknown ? 'accountNotMovedToUnknown' : null
  }
  if (notice.fromUnknown) {
    return notice.toUnknown ? 'accountSwitchBothUnknown' : 'accountSwitchFromUnknown'
  }
  return notice.toUnknown ? 'accountSwitchToUnknown' : null
}

/** Whether a catalog's value for `copy` renders with only its placeholders filled in. */
export function agentAccountUnknownCopyUsable(
  copy: AgentAccountUnknownCopy,
  value: unknown
): boolean {
  if (typeof value !== 'string' || !value.trim()) {
    return false
  }
  const placeholder = AGENT_ACCOUNT_UNKNOWN_COPY[copy].match(/\{\{\w+\}\}/)?.[0]
  const parts = placeholder ? value.split(placeholder) : [value]
  const placeholders = parts.length - 1
  return (
    (!placeholder || placeholders > 0) &&
    placeholders <= MAX_PLACEHOLDERS &&
    !parts.some((part) => /[{}]|\$t\(/.test(part))
  )
}
