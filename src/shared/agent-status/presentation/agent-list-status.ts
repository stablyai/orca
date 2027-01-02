/** A row's status in the desktop Agents list; the renderer's AgentDotState is this union. */
export type AgentListStatus =
  | 'working'
  | 'monitoring'
  | 'blocked'
  | 'waiting'
  | 'interrupted'
  // Transcript-derived failure is an outcome, distinct from live blocked attention.
  | 'failed'
  | 'done'
  | 'idle'
  // A live PTY with stale reporting proves only missing evidence, not idle/work/completion.
  | 'unverifiable'
  // The turn ended without a proven outcome; use the missing-evidence glyph, never completion.
  | 'unconfirmed'
  // Sidebar combines blocked/waiting as permission; retain its vocabulary with the shared question glyph/token.
  | 'permission'

// Use exhaustive, unique attention ranks so new states fail typecheck and recency cannot reorder headers.
export const AGENT_LIST_STATUS_RANK: Record<AgentListStatus, number> = {
  waiting: 0,
  blocked: 1,
  permission: 2,
  failed: 3,
  unconfirmed: 4,
  working: 5,
  monitoring: 6,
  // A user's Stop is not news, so it follows live work, but it is not a finish either.
  interrupted: 7,
  unverifiable: 8,
  done: 9,
  idle: 10
}

/** Waiting on the user, as desktop's rows and Needs You badge mean it; Failed and Couldn't confirm are outcomes. */
export function agentListStatusNeedsYou(status: AgentListStatus): boolean {
  return status === 'waiting' || status === 'blocked' || status === 'permission'
}

/** The status whose heading a row sits under; background tasks are still work. */
export function agentListHeadingStatus(status: AgentListStatus): AgentListStatus {
  return status === 'monitoring' ? 'working' : status
}

/** How the desktop Agents list shows one agent pane; unlisted panes are not in the list at all. */
export type AgentListVerdict =
  /** `unread`: a closed chat's finished turn not yet read, for its chat row. */
  | { listed: false; unread?: true }
  | {
      listed: true
      status: AgentListStatus
      unread: boolean
      clearable: boolean
      /** The row's recency, newest first within a status. */
      sortAt: number
      title: string
      /** The coordinator this worker nests under. */
      childOf?: string
      /** A finished worker the list hides while child agents are hidden. */
      foldedChild?: true
    }

/** The desktop window's verdicts by pane key, as of `publishedAt`. */
export type AgentListPublication = {
  publishedAt: number
  verdicts: Record<string, AgentListVerdict>
}

/** What the window sends main: the whole list, or the verdicts that changed since its last send. */
export type AgentListVerdictUpdate =
  | { kind: 'reset'; publication: AgentListPublication }
  | {
      kind: 'changes'
      publishedAt: number
      /** Changed or added verdicts by pane key. */
      changed: Record<string, AgentListVerdict>
      removed: string[]
    }

/** A paired client's Agents-list change; the desktop window applies it with its own Activity actions. */
export type AgentPaneActivityChange = {
  kind: 'read' | 'unread' | 'clear'
  paneKeys: string[]
  /** When set, skip panes that already received a newer turn than this timestamp. */
  upToTimestamp?: number
}

export type AgentPaneActivityRequest = AgentPaneActivityChange & { requestId: string }

export type AgentPaneActivityReply =
  | { requestId: string; publication: AgentListPublication }
  | { requestId: string; error: string }
