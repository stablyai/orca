import type { ExecutionHostId } from '../execution-host/execution-host'

/** Max items shown per dynamic section (Unread / Working) in the macOS menu bar dropdown. */
export const MAX_MENU_BAR_ACTIVITY_ITEMS_PER_SECTION = 8

export type MenuBarActivityItemStatus = 'needs-you' | 'failed' | 'done' | 'unread' | 'working'

export type MenuBarActivityTarget =
  | {
      readonly kind: 'workspace'
      readonly worktreeId: string
      readonly executionHostId?: ExecutionHostId
      readonly paneKey?: string
      readonly isChat?: boolean
    }
  | {
      readonly kind: 'bot'
      readonly botId: string
      readonly hostId: ExecutionHostId
      readonly homeWorkspaceKey: string
      readonly sessionId?: string
    }

export type MenuBarActivityItem = {
  /** Stable deduplication key (e.g. paneKey, workspace host identity, or bot ref key). */
  readonly key: string
  /** Concise primary display label (workspace name, chat title, or bot name). */
  readonly title: string
  /** Optional short secondary context (e.g. repo or workspace name). */
  readonly context?: string
  readonly status: MenuBarActivityItemStatus
  readonly target: MenuBarActivityTarget
}

export type MenuBarActivitySnapshot = {
  readonly unreadTotal: number
  readonly unread: readonly MenuBarActivityItem[]
  readonly workingTotal: number
  readonly working: readonly MenuBarActivityItem[]
}

export const EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT: MenuBarActivitySnapshot = {
  unreadTotal: 0,
  unread: [],
  workingTotal: 0,
  working: []
}

function sameTarget(a: MenuBarActivityTarget, b: MenuBarActivityTarget): boolean {
  if (a.kind !== b.kind) {
    return false
  }
  if (a.kind === 'workspace' && b.kind === 'workspace') {
    return (
      a.worktreeId === b.worktreeId &&
      a.executionHostId === b.executionHostId &&
      a.paneKey === b.paneKey &&
      a.isChat === b.isChat
    )
  }
  if (a.kind === 'bot' && b.kind === 'bot') {
    return (
      a.botId === b.botId &&
      a.hostId === b.hostId &&
      a.homeWorkspaceKey === b.homeWorkspaceKey &&
      a.sessionId === b.sessionId
    )
  }
  return false
}

function sameItemList(
  a: readonly MenuBarActivityItem[],
  b: readonly MenuBarActivityItem[]
): boolean {
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i++) {
    const left = a[i]!
    const right = b[i]!
    if (
      left.key !== right.key ||
      left.title !== right.title ||
      left.context !== right.context ||
      left.status !== right.status ||
      !sameTarget(left.target, right.target)
    ) {
      return false
    }
  }
  return true
}

export function sameMenuBarActivitySnapshot(
  a: MenuBarActivitySnapshot | null,
  b: MenuBarActivitySnapshot | null
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  return (
    a.unreadTotal === b.unreadTotal &&
    a.workingTotal === b.workingTotal &&
    sameItemList(a.unread, b.unread) &&
    sameItemList(a.working, b.working)
  )
}
