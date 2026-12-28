import type { PersistedState } from '../../orca-profiles/persisted-state-types'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  parseWorkspaceKey
} from '../../workspace/identity/workspace-scope'
import { getWorktreePathBasenameFromId } from '../id'

type MoveSourceState = Pick<
  PersistedState,
  'crossStoreLineageByChildKey' | 'worktreeMeta' | 'folderWorkspaces'
>

/** Its message is user-facing: it names the workspace and what to do. */
export class CrossStoreLinkedWorkspaceMoveError extends Error {}

/** Moves don't carry links to a parent on another machine; refuse before anything changes. */
export function assertNoCrossStoreLinkedWorkspaceInMove(
  state: MoveSourceState,
  inMove: (childKey: string) => boolean
): void {
  // Raw keys: an entry this build can't read still names a linked child.
  const linked = Object.keys(state.crossStoreLineageByChildKey ?? {}).find(inMove)
  if (linked !== undefined) {
    throw new CrossStoreLinkedWorkspaceMoveError(
      `"${workspaceName(state, linked)}" is nested under a workspace on another machine. Remove its parent, then move the project. Nothing was changed.`
    )
  }
}

function workspaceName(state: MoveSourceState, childKey: string): string {
  const scope = parseWorkspaceKey(childKey)
  if (scope?.type === 'folder') {
    const folder = state.folderWorkspaces.find((row) => row.id === scope.folderWorkspaceId)
    return folder?.name ?? scope.folderWorkspaceId
  }
  const worktreeId = normalizeWorkspaceSessionKeyToWorkspaceId(childKey)
  return (
    state.worktreeMeta[worktreeId]?.displayName ||
    getWorktreePathBasenameFromId(worktreeId) ||
    worktreeId
  )
}
