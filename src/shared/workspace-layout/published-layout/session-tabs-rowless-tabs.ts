// COMPAT(session-tabs-clients): goes with old-client/old-client-session-tabs-projection.
// Tabs a main-owned layout holds that session.tabs lists no row for: session.tabs.close cannot find
// them, so only a layout close reaches them.

import type { EditorTabView } from '../../editor/views/editor-tab-view-types'
import type { TabContentType } from '../tab-groups/tab-types'

/** A combined diff's sources (all changes, a branch, a commit): their display labels are not paths. */
export function isCombinedDiffSource(diffSource: string | undefined): boolean {
  return diffSource?.startsWith('combined-') === true
}

/** Virtual views have no file to read and no compatible session.tabs kind. */
const ROWLESS_KINDS: ReadonlySet<TabContentType> = new Set([
  'conflict-review',
  'git-graph',
  'pull-request',
  'check-details'
])

/** Whether session.tabs lists no row for this editor-kind tab (old-client-session-tabs-projection). */
export function sessionTabsListNoRow(tab: {
  kind: TabContentType
  editorView?: { view: EditorTabView }
}): boolean {
  if (ROWLESS_KINDS.has(tab.kind)) {
    return true
  }
  if (tab.kind !== 'diff') {
    return false
  }
  const view = tab.editorView?.view
  return view?.mode !== 'diff' || isCombinedDiffSource(view.diffSource)
}
