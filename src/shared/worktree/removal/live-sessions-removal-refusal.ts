/** Error code for non-force `worktree rm` refused while terminals or agent sessions are still live (#71855). */
export const WORKTREE_LIVE_SESSIONS_REMOVAL_CODE = 'worktree_live_sessions'

export type LiveTerminalRefusalEntry = {
  /** Public terminal handle when minted, otherwise the provider/runtime PTY id. */
  id: string
  handle?: string
  title?: string
}

export type LiveAgentSessionRefusalEntry = {
  /** Provider name only — never expose structured session ids (#11960). */
  agent: string
}

export type WorktreeLiveSessionsRefusalData = {
  worktreeId: string
  terminals: readonly LiveTerminalRefusalEntry[]
  agentSessions: readonly LiveAgentSessionRefusalEntry[]
  /** True when live-session liveness could not be verified (e.g. PTY provider unreachable). */
  unverifiable?: true
  reason?: string
  nextSteps: readonly string[]
}

const MAX_NAMED_TERMINALS = 10

export const WORKTREE_LIVE_SESSIONS_NEXT_STEPS: readonly string[] = [
  'Close live terminals and agent sessions, then retry.',
  'Or re-run with --force to remove anyway.'
]

function describeLiveTerminals(terminals: readonly LiveTerminalRefusalEntry[]): string {
  const noun = terminals.length === 1 ? 'live terminal' : 'live terminals'
  const shown = terminals.slice(0, MAX_NAMED_TERMINALS).map((terminal) => {
    const label = terminal.handle ?? terminal.id
    const title = terminal.title?.trim()
    return title ? `${label} (${title})` : label
  })
  const overflow = terminals.length - shown.length
  const names = overflow > 0 ? `${shown.join(', ')}, and ${overflow} more` : shown.join(', ')
  return `${terminals.length} ${noun} (${names})`
}

function describeLiveAgentSessions(sessions: readonly LiveAgentSessionRefusalEntry[]): string {
  const noun = sessions.length === 1 ? 'live agent session' : 'live agent sessions'
  const providers = [...new Set(sessions.map((session) => session.agent))].sort().join(', ')
  return `${sessions.length} ${noun} (${providers})`
}

export function formatWorktreeLiveSessionsRefusal(data: WorktreeLiveSessionsRefusalData): string {
  if (data.unverifiable) {
    const detail = data.reason ? ` (${data.reason})` : ''
    return `Refusing to remove worktree ${data.worktreeId}: could not verify that terminals and agent sessions stopped${detail}. Nothing was stopped or deleted. Pass --force to skip this check.`
  }
  const parts: string[] = []
  if (data.terminals.length > 0) {
    parts.push(describeLiveTerminals(data.terminals))
  }
  if (data.agentSessions.length > 0) {
    parts.push(describeLiveAgentSessions(data.agentSessions))
  }
  const summary = parts.length > 0 ? parts.join(' and ') : 'live terminals or agent sessions'
  return `Refusing to remove worktree ${data.worktreeId}: ${summary} still running. Close them first, or pass --force to remove anyway.`
}

export class WorktreeLiveSessionsRemovalError extends Error {
  readonly code = WORKTREE_LIVE_SESSIONS_REMOVAL_CODE
  readonly data: WorktreeLiveSessionsRefusalData

  constructor(data: WorktreeLiveSessionsRefusalData, message?: string) {
    super(message ?? formatWorktreeLiveSessionsRefusal(data))
    this.name = 'WorktreeLiveSessionsRemovalError'
    this.data = data
  }
}
