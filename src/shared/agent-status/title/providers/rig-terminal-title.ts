import type { AgentStatus } from '../agent-title-core'

// rig 0.47 (rig-tui title.rs) titles exactly `rig · <state>`; a failed turn waits at the composer like idle.
const RIG_TITLE_PREFIX = 'rig \u00B7 '
const RIG_STATUS_BY_STATE: Readonly<Record<string, AgentStatus>> = {
  working: 'working',
  'needs you': 'permission',
  error: 'idle',
  idle: 'idle'
}

export function rigTitleStatus(title: string | null | undefined): AgentStatus | null {
  const trimmed = title?.trim() ?? ''
  if (!trimmed.startsWith(RIG_TITLE_PREFIX)) {
    return null
  }
  const state = trimmed.slice(RIG_TITLE_PREFIX.length)
  // Why hasOwn: a state named `constructor` must not resolve to an Object.prototype member.
  return Object.hasOwn(RIG_STATUS_BY_STATE, state) ? RIG_STATUS_BY_STATE[state] : null
}

export function isRigTerminalTitle(title: string | null | undefined): boolean {
  return rigTitleStatus(title) !== null
}
