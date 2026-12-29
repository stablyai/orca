import type { LayoutTab, WorkspaceLayout } from '../workspace-layout-model'
import { leafIdsOf } from './workspace-layout-command-steps'

/** A finished Setup closes only while it is one unpinned pane and the workspace keeps another tab. */
export function setupTabMayAutoClose(workspace: WorkspaceLayout, tab: LayoutTab): boolean {
  return (
    tab.kind === 'terminal' &&
    !tab.isPinned &&
    leafIdsOf(tab).length === 1 &&
    workspace.tabs.some((other) => other.id !== tab.id)
  )
}
