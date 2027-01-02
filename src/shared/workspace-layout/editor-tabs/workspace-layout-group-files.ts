import { findTab } from '../commands/workspace-layout-command-steps'
import type { LayoutTab, WorkspaceLayout } from '../workspace-layout-model'

export const EDITOR_KINDS: ReadonlySet<LayoutTab['kind']> = new Set<LayoutTab['kind']>([
  'editor',
  'diff',
  'conflict-review',
  'check-details',
  'git-graph'
])

/** A layout-owner group must show only one tab per file/kind; otherwise closing the visible tab leaves an unreachable duplicate. */
export function groupShowsTabFile(
  workspace: WorkspaceLayout,
  groupId: string,
  tab: Pick<LayoutTab, 'id' | 'kind' | 'entityId'>
): boolean {
  if (!EDITOR_KINDS.has(tab.kind)) {
    return false
  }
  return (
    workspace.groups
      .find((group) => group.id === groupId)
      ?.tabOrder.some((id) => {
        const other = id === tab.id ? undefined : findTab(workspace, id)
        return other?.kind === tab.kind && other.entityId === tab.entityId
      }) === true
  )
}
