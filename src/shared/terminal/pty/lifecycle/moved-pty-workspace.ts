// A terminal's id names the workspace it started in. A person can move it to another; the pane it is in says so.

import type { WorkspaceSessionState } from '../../../workspace-session/workspace-session-state-types'
import { isPtySessionIdOwnedByWorktree, parsePtySessionId } from './pty-session-id-format'

type PaneRecords = Pick<WorkspaceSessionState, 'tabsByWorktree' | 'terminalLayoutsByTabId'>

const NONE: ReadonlyMap<string, string> = new Map()
const byLayouts = new WeakMap<
  object,
  { tabs: PaneRecords['tabsByWorktree']; moved: ReadonlyMap<string, string> }
>()
let readPaneRecords: () => Iterable<PaneRecords> = () => []

/** Each process reads its own copy: main its saved sessions, a window its store. */
export function readMovedPtysFrom(read: () => Iterable<PaneRecords>): void {
  readPaneRecords = read
}

function movedPtysOf({
  tabsByWorktree,
  terminalLayoutsByTabId
}: PaneRecords): ReadonlyMap<string, string> {
  if (!terminalLayoutsByTabId) {
    return NONE
  }
  const known = byLayouts.get(terminalLayoutsByTabId)
  if (known && (known.moved === NONE || known.tabs === tabsByWorktree)) {
    return known.moved
  }
  const tabIdByPtyId = new Map<string, string>()
  for (const tabId in terminalLayoutsByTabId) {
    const layout = terminalLayoutsByTabId[tabId]
    for (const leafId in layout?.movedPtyIdsByLeafId) {
      const ptyId = layout.movedPtyIdsByLeafId[leafId]
      if (ptyId && layout.ptyIdsByLeafId?.[leafId] === ptyId) {
        tabIdByPtyId.set(ptyId, tabId)
      }
    }
  }
  let moved = NONE
  if (tabIdByPtyId.size > 0) {
    const workspaces = new Map<string, string>()
    const worktreeIdByTabId = new Map(
      Object.entries(tabsByWorktree ?? {}).flatMap(([worktreeId, tabs]) =>
        tabs.map((tab) => [tab.id, worktreeId] as const)
      )
    )
    for (const [ptyId, tabId] of tabIdByPtyId) {
      const worktreeId = worktreeIdByTabId.get(tabId)
      if (worktreeId) {
        workspaces.set(ptyId, worktreeId)
      }
    }
    moved = workspaces
  }
  byLayouts.set(terminalLayoutsByTabId, { tabs: tabsByWorktree, moved })
  return moved
}

/** The workspace a person moved this terminal to; undefined for one still where it started. */
export function movedPtyWorkspace(ptyId: string): string | undefined {
  for (const records of readPaneRecords()) {
    const workspace = movedPtysOf(records).get(ptyId)
    if (workspace) {
      return workspace
    }
  }
  return undefined
}

/** The workspace a terminal belongs to by its id, unless it was moved. */
export function workspaceOfPtyId(ptyId: string): string | null {
  return movedPtyWorkspace(ptyId) ?? parsePtySessionId(ptyId).worktreeId
}

/** `isPtySessionIdOwnedByWorktree`, for a terminal that may have been moved. */
export function isPtyOwnedByWorktree(ptyId: string, worktreeId: string): boolean {
  const moved = movedPtyWorkspace(ptyId)
  return moved ? moved === worktreeId : isPtySessionIdOwnedByWorktree(ptyId, worktreeId)
}

/** Whether a pane of this workspace runs a terminal of its own: one started here, or moved here. Reads only this workspace. */
export function isPanePtyOfWorktree(ptyId: string, worktreeId: string): boolean {
  if (isPtySessionIdOwnedByWorktree(ptyId, worktreeId)) {
    return true
  }
  for (const { tabsByWorktree, terminalLayoutsByTabId } of readPaneRecords()) {
    for (const { id } of tabsByWorktree?.[worktreeId] ?? []) {
      const layout = terminalLayoutsByTabId?.[id]
      const moved = layout?.movedPtyIdsByLeafId
      if (
        moved &&
        Object.keys(moved).some(
          (leafId) => moved[leafId] === ptyId && layout.ptyIdsByLeafId?.[leafId] === ptyId
        )
      ) {
        return true
      }
    }
  }
  return false
}
