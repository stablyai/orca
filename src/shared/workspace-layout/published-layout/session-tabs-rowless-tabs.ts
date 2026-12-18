// COMPAT(session-tabs-clients): goes with old-client/old-client-session-tabs-projection.
// Tabs a main-owned layout holds that session.tabs lists no row for: session.tabs.close cannot find
// them, so only a layout close reaches them.

import type { TabContentType } from '../tab-groups/tab-types'
import { editorTabFile } from '../editor-tabs/workspace-layout-editor-tab-file'

/** A combined diff's sources (all changes, a branch, a commit): their display labels are not paths. */
export function isCombinedDiffSource(diffSource: string | undefined): boolean {
  return diffSource?.startsWith('combined-') === true
}

/** Whether a diff tab showing this view has no row: a combined diff, or no diff view at all. */
export function isRowlessDiffView(
  view: { mode: string; diffSource?: string } | undefined
): boolean {
  return view?.mode !== 'diff' || isCombinedDiffSource(view.diffSource)
}

/** Virtual views have no file to read and no compatible session.tabs kind. */
const ROWLESS_KINDS: ReadonlySet<TabContentType> = new Set([
  'conflict-review',
  'git-graph',
  'pull-request',
  'check-details'
])

type RowTab = {
  kind: TabContentType
  entityId: string
  editorView?: { view: { mode: string; diffSource?: string } }
}

/** Views that have no session row even when handed over with a file. */
export function isRowlessEditorView(
  kind: TabContentType,
  editorView: RowTab['editorView']
): boolean {
  return ROWLESS_KINDS.has(kind) || (kind === 'diff' && isRowlessDiffView(editorView?.view))
}

/** Whether session.tabs lists no row for this editor-kind tab of `workspace`; false for every
 *  other kind, whose closes go by their own paths. */
export function sessionTabsListNoRow(
  tab: RowTab,
  workspace: Parameters<typeof editorTabFile>[0]
): boolean {
  if (tab.kind !== 'editor') {
    return isRowlessEditorView(tab.kind, tab.editorView)
  }
  // A markdown preview is listed from its view; any other editor tab from the file it shows.
  return tab.editorView?.view.mode !== 'markdown-preview' && !editorTabFile(workspace, tab.entityId)
}
