import type { AgentStatus } from '../agent-title-core'

// MiniMax Code ≥0.6.12 titles default to `<status> | <session> | MCode`; the session falls back to the folder name, so
// it is never empty. Looser shapes (no leading status, two parts, a wrapper or another agent's `OC |`/`. ` prefix) are
// not distinctive enough to claim a pane, so OSC 7501 and the foreground process decide those.
const MCODE_TITLE_SEPARATOR = ' | '
const MCODE_APP_NAME = 'MCode'
const MCODE_STATUS_BY_LABEL: Readonly<Record<string, AgentStatus>> = {
  Ready: 'idle',
  Working: 'working',
  'Needs approval': 'permission',
  'Needs input': 'permission',
  'Needs login': 'permission',
  Done: 'idle',
  Failed: 'idle',
  Stopped: 'idle',
  Error: 'idle'
}

export function mcodeTitleStatus(title: string | null | undefined): AgentStatus | null {
  const parts = title?.trim().split(MCODE_TITLE_SEPARATOR) ?? []
  const status = parts[0] ?? ''
  // Why hasOwn: a status part named `constructor` must not resolve to an Object.prototype member.
  if (
    parts.length < 3 ||
    parts.at(-1) !== MCODE_APP_NAME ||
    !Object.hasOwn(MCODE_STATUS_BY_LABEL, status)
  ) {
    return null
  }
  return MCODE_STATUS_BY_LABEL[status]
}

export function isMCodeTerminalTitle(title: string | null | undefined): boolean {
  return mcodeTitleStatus(title) !== null
}

/** Strip MCode's leading `Working | ` status prefix so stale exit titles stop reporting working. */
export function clearMCodeWorkingTitle(title: string): string | null {
  if (mcodeTitleStatus(title) !== 'working') {
    return null
  }
  let current = title.trim()
  while (mcodeTitleStatus(current) === 'working') {
    current = current.slice(`Working${MCODE_TITLE_SEPARATOR}`.length).trimStart()
  }
  return current
}
