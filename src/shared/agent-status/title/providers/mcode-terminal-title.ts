import type { AgentStatus } from '../agent-title-core'

// MiniMax Code ≥0.6.12 titles default to `<status> | <session> | MCode`. Without its status part the title is not
// distinctive enough to claim a pane (another agent's task text can end in `| MCode`), so OSC 7501 and the process decide.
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
  if (parts.length < 2 || parts.at(-1) !== MCODE_APP_NAME) {
    return null
  }
  // Wrapper labels (ssh/tmux) may precede the status part.
  for (const part of parts.slice(0, -1)) {
    // Why hasOwn: a session named `constructor` must not resolve to an Object.prototype member.
    if (Object.hasOwn(MCODE_STATUS_BY_LABEL, part)) {
      return MCODE_STATUS_BY_LABEL[part]
    }
  }
  return null
}

export function isMCodeTerminalTitle(title: string | null | undefined): boolean {
  return mcodeTitleStatus(title) !== null
}
