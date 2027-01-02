// Apply pure layout commands synchronously so runtime arrival order remains authoritative.

import { clientLayoutCommand } from './client-views/workspace-layout-client-command'
import {
  closeBrowserPage,
  openBrowserPage,
  replaceTabContent,
  setBrowserTabProfile
} from './commands/workspace-layout-browser-commands'
import { applied, refuse, type Applied } from './commands/workspace-layout-command-steps'
import type {
  CommandOf,
  LayoutCommand,
  LayoutContext,
  RenameTabsCommand
} from './workspace-layout-command-types'
import {
  openAgentSessionTab,
  openRoomTab,
  openBrowserTab,
  openEditorTab
} from './commands/workspace-layout-content-commands'
import {
  moveTab,
  moveTabs,
  openInNewGroup,
  setGroupRatios,
  splitGroup
} from './commands/workspace-layout-group-commands'
import { closeEmptyGroup, createEmptyGroup } from './commands/workspace-layout-empty-group-commands'
import { renameEditorFiles } from './editor-tabs/workspace-layout-editor-rekey'
import { clearEditorFileUntitled } from './editor-tabs/workspace-layout-editor-untitled'
import { openSimulatorTab } from './commands/workspace-layout-simulator-tab'
import { balanceChangedGroupRuns } from './tab-groups/tab-group-balance'
import { updateLegacyPersistence } from './persistence/workspace-layout-legacy-persistence'
import { runDroppedLeafStep } from './commands/workspace-layout-dropped-leaves'
import type { WorkspaceLayoutModel } from './workspace-layout-model'
import { withWorkspace } from './commands/workspace-layout-removal'
import {
  closePane,
  equalizePanes,
  movePane,
  movePaneToNewTab,
  renamePane,
  setPaneGrid,
  releasePaneTerminal,
  setPaneRatios,
  splitPane
} from './commands/workspace-layout-pane-commands'
import { movePaneToTab } from './commands/workspace-layout-move-pane-to-tab'
import { restartPane, sleep, startPane, wake } from './commands/workspace-layout-process-commands'
import {
  closeTabs,
  createTerminalTab,
  promotePreviewTab,
  setChatPane,
  setTabProps
} from './commands/workspace-layout-tab-commands'
import { renameTab } from './commands/workspace-layout-tab-rename'
import { moveTabToWorkspace } from './editor-tabs/workspace-layout-workspace-move'
import { applyDefaultTabs } from './commands/workspace-layout-default-tabs'

const CREATES_WORKSPACE = new Set<LayoutCommand['type']>([
  'createTerminalTab',
  'openEditorTab',
  'openBrowserTab',
  'openAgentSessionTab',
  'openSimulatorTab',
  'openRoomTab'
])

export function renameTabCommandsOf(command: RenameTabsCommand): CommandOf<'renameTab'>[] {
  return command.renames.map(({ workspace, tabId, title, replaceExisting }) => ({
    type: 'renameTab',
    workspace,
    tabId,
    kind: command.kind,
    title,
    ...(replaceExisting ? { replaceExisting } : {})
  }))
}

export function applyLayoutCommand(
  model: WorkspaceLayoutModel,
  command: LayoutCommand,
  context: LayoutContext
): Applied {
  if (context.visibility?.resolve) {
    context = { ...context, visibility: context.visibility.resolve(model) }
  }
  const refusal = context.visibility?.validate?.(command)
  if (refusal) {
    return refuse(refusal)
  }
  const translated = clientLayoutCommand(model, command, context.visibility, context.mintId)
  if (translated.type === 'refused') {
    return refuse(translated.code)
  }
  const result = applyCommand(model, translated, context)
  const hiddenResult = result.ok && context.visibility?.validate?.(command, result.result)
  if (hiddenResult) {
    return refuse(hiddenResult)
  }
  // An unchanged model stays the same object, so callers can tell a no-op from a write.
  if (!result.ok || result.model === model) {
    return result
  }
  const balanced =
    context.equalizeGroupSplits === false ? result.model : withBalancedGroups(model, result.model)
  const next = updateLegacyPersistence(model, balanced)
  return {
    ...result,
    model: context.droppedLeafReason
      ? runDroppedLeafStep(model, next, context.droppedLeafReason, context.now())
      : next
  }
}

function withBalancedGroups(
  before: WorkspaceLayoutModel,
  after: WorkspaceLayoutModel
): WorkspaceLayoutModel {
  let next = after
  for (const [key, workspace] of Object.entries(after.workspaces)) {
    const groupLayout = balanceChangedGroupRuns(
      before.workspaces[key]?.groupLayout,
      workspace.groupLayout
    )
    if (groupLayout !== workspace.groupLayout) {
      next = withWorkspace(next, key, { ...workspace, groupLayout })
    }
  }
  return next
}

function applyCommand(
  model: WorkspaceLayoutModel,
  command: LayoutCommand,
  context: LayoutContext
): Applied {
  if (command.type === 'setDefaultTabsApplied') {
    return setDefaultTabsApplied(model, command.workspace)
  }
  if (command.type === 'applyDefaultTabs') {
    return applyDefaultTabs(model, command, context, setDefaultTabsApplied)
  }
  if (!model.workspaces[command.workspace] && !CREATES_WORKSPACE.has(command.type)) {
    // Closing what is already gone is not an error (#10747).
    if (command.type === 'closeTabs') {
      return applied(model, { alreadyClosed: true, closed: command.tabIds, refused: [] })
    }
    return command.type === 'closePane'
      ? applied(model, { alreadyClosed: true })
      : refuse('workspace_not_found')
  }
  switch (command.type) {
    case 'createTerminalTab':
      return openInNewGroup(model, command, (next) => createTerminalTab(next, command, context))
    case 'splitPane':
      return splitPane(model, command, context)
    case 'closePane':
      return closePane(model, command)
    case 'closeTabs':
      return closeTabs(model, command, context)
    case 'moveTab':
      return moveTab(model, command, context)
    case 'moveTabs':
      return moveTabs(model, command, context)
    case 'splitGroup':
      return splitGroup(model, command, context)
    case 'createEmptyGroup':
      return createEmptyGroup(model, command)
    case 'closeEmptyGroup':
      return closeEmptyGroup(model, command)
    case 'setGroupRatios':
      return setGroupRatios(model, command, context.visibility)
    case 'setPaneRatios':
      return setPaneRatios(model, command)
    case 'movePane':
      return movePane(model, command)
    case 'movePaneToTab':
      return movePaneToTab(model, command, context)
    case 'equalizePanes':
      return equalizePanes(model, command)
    case 'movePaneToNewTab':
      return movePaneToNewTab(model, command, context)
    case 'renameTab':
      return renameTab(model, command)
    case 'renamePane':
      return renamePane(model, command)
    case 'setPaneGrid':
      return setPaneGrid(model, command)
    case 'releasePaneTerminal':
      return releasePaneTerminal(model, command)
    case 'setTabProps':
      return setTabProps(model, command, context)
    case 'setChatPane':
      return setChatPane(model, command)
    case 'openEditorTab':
      return openInNewGroup(model, command, (next) => openEditorTab(next, command, context))
    case 'openSimulatorTab':
      return openInNewGroup(model, command, (next) => openSimulatorTab(next, command, context))
    case 'promotePreviewTab':
      return promotePreviewTab(model, command)
    case 'clearEditorFileUntitled':
      return clearEditorFileUntitled(model, command)
    case 'moveTabToWorkspace':
      return moveTabToWorkspace(model, command, context)
    case 'renameEditorFiles':
      return renameEditorFiles(model, command)
    case 'openBrowserTab':
      return openInNewGroup(model, command, (next) => openBrowserTab(next, command, context))
    case 'openBrowserPage':
      return openBrowserPage(model, command)
    case 'closeBrowserPage':
      return closeBrowserPage(model, command)
    case 'replaceTabContent':
      return replaceTabContent(model, command)
    case 'setBrowserTabProfile':
      return setBrowserTabProfile(model, command)
    case 'openAgentSessionTab':
      return openInNewGroup(model, command, (next) => openAgentSessionTab(next, command, context))
    case 'openRoomTab':
      return openInNewGroup(model, command, (next) => openRoomTab(next, command, context))
    case 'startPane':
      return startPane(model, command, context)
    case 'restartPane':
      return restartPane(model, command)
    case 'sleep':
      return sleep(model, command, context)
    case 'wake':
      return wake(model, command)
  }
}

// A record, not a layout: a workspace with no tabs yet (zero templates) is marked, not created.
function setDefaultTabsApplied(model: WorkspaceLayoutModel, workspace: string): Applied {
  const marks = model.records.defaultTabsAppliedByWorkspace
  if (marks?.[workspace]) {
    return applied(model)
  }
  return applied({
    ...model,
    records: { ...model.records, defaultTabsAppliedByWorkspace: { ...marks, [workspace]: true } }
  })
}
