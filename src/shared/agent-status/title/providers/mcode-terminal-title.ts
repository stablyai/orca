import type { AgentStatus } from '../agent-title-core'

// MiniMax Code ≥0.6.12 titles default to `<status> | <session> | MCode`; tui.terminalTitle may drop parts.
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

function mcodeTitleParts(title: string): string[] | null {
  const parts = title.trim().split(MCODE_TITLE_SEPARATOR)
  return parts.at(-1) === MCODE_APP_NAME ? parts : null
}

/** The trailing app-name part is MCode's own marker; the word elsewhere is session or task text. */
export function isMCodeTerminalTitle(title: string | null | undefined): boolean {
  return title ? mcodeTitleParts(title) !== null : false
}

export function mcodeTitleStatus(title: string | null | undefined): AgentStatus | null {
  const parts = title ? mcodeTitleParts(title) : null
  if (!parts) {
    return null
  }
  for (const part of parts) {
    const status = MCODE_STATUS_BY_LABEL[part]
    if (status) {
      return status
    }
  }
  return 'idle'
}
