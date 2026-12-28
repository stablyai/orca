import { translateGroupRatioIntents } from '../client-views/workspace-layout-client-command'
import {
  visibleGroupTree,
  visibleLayoutGroups,
  type LayoutClientVisibility
} from '../client-views/workspace-layout-client-visibility'
import { equalizeWorkspaceSplits } from '../tab-groups/equalize-workspace-splits'
import { changedSplitRatios, withGroupSplitRatios } from '../tab-groups/split-ratio-intents'
import type { WorkspaceLayout, WorkspaceLayoutModel } from '../workspace-layout-model'
import { withWorkspace } from './workspace-layout-removal'

function visibleIds(workspace: WorkspaceLayout, visibility: LayoutClientVisibility): Set<string> {
  return new Set(visibleLayoutGroups(workspace, visibility).map((group) => group.id))
}

/** Size the window's visible groups and commit their dividers with the layout change. */
export function equalizeChangedGroups(
  before: WorkspaceLayoutModel,
  after: WorkspaceLayoutModel,
  key: string,
  visibility?: LayoutClientVisibility,
  movedGroupId?: string
): WorkspaceLayoutModel {
  const old = before.workspaces[key]
  const next = after.workspaces[key]
  const layout = next?.groupLayout
  if (
    !old ||
    !next ||
    !layout ||
    layout.type === 'leaf' ||
    (!movedGroupId && old.groups === next.groups)
  ) {
    return after
  }

  let groupLayout
  if (visibility) {
    const ids = visibleIds(next, visibility)
    const previousIds = visibleIds(old, visibility)
    if (!movedGroupId && previousIds.size === ids.size) {
      return after
    }
    const shown = visibleGroupTree(layout, ids)
    if (!shown) {
      return after
    }
    const prior = visibleGroupTree(old.groupLayout, previousIds)
    const balanced = equalizeWorkspaceSplits(prior, shown, movedGroupId)
    if (balanced === shown) {
      return after
    }
    const ratios = translateGroupRatioIntents(layout, ids, changedSplitRatios(shown, balanced))
    groupLayout = ratios && withGroupSplitRatios(layout, ratios)
  } else {
    groupLayout = equalizeWorkspaceSplits(old.groupLayout, layout, movedGroupId)
  }
  return groupLayout && groupLayout !== layout
    ? withWorkspace(after, key, { ...next, groupLayout })
    : after
}
