// Resolve which workspaces a window's entries patch touched so its WindowViewRecord covers only those.

import type { WorkspaceSessionEntriesPatch } from '../../workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionPatch } from '../../workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'

const WORKSPACE_KEYED: readonly string[] = [
  'tabsByWorktree',
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts',
  'openFilesByWorktree',
  'browserTabsByWorktree'
]
const ROW_KEYED: readonly string[] = ['terminalLayoutsByTabId']

/**
 * The workspaces a window's entries patch changed layout records of or visited, which its view record covers; null
 * when a layout field went whole. `windows`: the window's own copies of the partition, which say where each row is listed.
 */
export function viewRecordWorkspacesOf(
  windows: readonly WorkspaceSessionPatch[],
  patch: WorkspaceSessionEntriesPatch
): Set<string> | null {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return null
  }
  const changed = new Set<string>()
  if (
    Object.keys(patch.fields).some(
      (field) => WORKSPACE_KEYED.includes(field) || ROW_KEYED.includes(field)
    )
  ) {
    return null
  }
  // A visit keeps an empty workspace's owner rows, so a recorded close survives relaunch.
  for (const key of Object.keys(patch.fields.lastVisitedAtByWorktreeId ?? {})) {
    changed.add(key)
  }
  let listedIn: Map<string, string[]> | null = null
  for (const [field, changes] of Object.entries(patch.entries)) {
    const keys = [...Object.keys(changes?.set ?? {}), ...(changes?.remove ?? [])]
    if (WORKSPACE_KEYED.includes(field) || field === 'lastVisitedAtByWorktreeId') {
      keys.forEach((key) => changed.add(key))
    } else if (ROW_KEYED.includes(field)) {
      listedIn ??= workspacesListingRows(windows)
      for (const rowId of keys) {
        const homes = listedIn.get(rowId)
        if (!homes) {
          return null
        }
        homes.forEach((home) => changed.add(home))
      }
    }
  }
  return changed
}

/** Row id → every workspace whose rows list it in any of the copies: a row two workspaces list is changed in both. */
function workspacesListingRows(windows: readonly WorkspaceSessionPatch[]): Map<string, string[]> {
  const listed = new Map<string, string[]>()
  const lists = windows.flatMap((window) => Object.entries(window.tabsByWorktree ?? {}))
  for (const [key, rows] of lists) {
    for (const row of rows) {
      const homes = listed.get(row.id)
      if (!homes) {
        listed.set(row.id, [key])
      } else if (!homes.includes(key)) {
        homes.push(key)
      }
    }
  }
  return listed
}
