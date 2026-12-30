import { ownedEditorFileId } from '../../workspace-session/workspace-session-pane-ownership'
import type {
  PublishedPane,
  PublishedTab,
  PublishedWorkspaceLayout
} from './workspace-layout-published'
import type { PublishedPaneBinding, PublishedPaneTree } from './workspace-layout-records'

export function extractPublishedPaneBinding(pane: PublishedPane): PublishedPaneBinding | null {
  const {
    ptyId,
    terminalHandle,
    ptyGeneration,
    status,
    statusReason,
    startFinal,
    exitCode,
    resumeOutcome,
    launchStatus
  } = pane
  if (
    ptyId === undefined &&
    terminalHandle === undefined &&
    ptyGeneration === undefined &&
    status === undefined &&
    statusReason === undefined &&
    startFinal === undefined &&
    exitCode === undefined &&
    resumeOutcome === undefined &&
    launchStatus === undefined
  ) {
    return null
  }
  return {
    leafId: pane.leafId,
    ...(ptyId !== undefined ? { ptyId } : {}),
    ...(terminalHandle !== undefined ? { terminalHandle } : {}),
    ...(ptyGeneration !== undefined ? { ptyGeneration } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(statusReason !== undefined ? { statusReason } : {}),
    ...(startFinal !== undefined ? { startFinal } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(resumeOutcome !== undefined ? { resumeOutcome } : {}),
    ...(launchStatus !== undefined ? { launchStatus } : {})
  }
}

export function extractPublishedPaneTree(tab: PublishedTab): PublishedPaneTree | null {
  if (!tab.terminal) {
    return null
  }
  const { root, panes, chatLeafId } = tab.terminal
  return {
    tabId: tab.id,
    root,
    ...(chatLeafId !== undefined ? { chatLeafId } : {}),
    panes: panes.map(
      ({
        ptyId: _ptyId,
        terminalHandle: _terminalHandle,
        ptyGeneration: _ptyGeneration,
        status: _status,
        statusReason: _statusReason,
        startFinal: _startFinal,
        exitCode: _exitCode,
        resumeOutcome: _resumeOutcome,
        launchStatus: _launchStatus,
        ...pane
      }) => pane
    )
  }
}

/** True when every record key across tabs, panes, editor files, and browser tabs is unique. */
export function hasUniquePublishedRecordKeys(layout: PublishedWorkspaceLayout): boolean {
  const tabIds = new Set<string>()
  const leafIds = new Set<string>()
  for (const tab of layout.tabs) {
    if (tabIds.has(tab.id)) {
      return false
    }
    tabIds.add(tab.id)
    if (tab.terminal) {
      for (const pane of tab.terminal.panes) {
        if (leafIds.has(pane.leafId)) {
          return false
        }
        leafIds.add(pane.leafId)
      }
    }
  }
  if (layout.editorFiles.length > 1) {
    const fileKeys = new Set<string>()
    for (const file of layout.editorFiles) {
      const key = ownedEditorFileId(file.filePath, '', file.runtimeEnvironmentId)
      if (fileKeys.has(key)) {
        return false
      }
      fileKeys.add(key)
    }
  }
  if (layout.browserTabs.length > 1) {
    const browserIds = new Set<string>()
    for (const tab of layout.browserTabs) {
      if (browserIds.has(tab.id)) {
        return false
      }
      browserIds.add(tab.id)
    }
  }
  return true
}
