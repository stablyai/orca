import type { KeybindingActionId } from './types'
import { DEFINITIONS_BY_ID } from './definitions'

export const WINDOW_SEQUENCE_ACTION_IDS = new Set<KeybindingActionId>([
  'app.settings',
  'app.forceReload',
  'worktree.palette',
  'floatingTerminal.toggle',
  'sidebar.left.toggle',
  'sidebar.right.toggle',
  'sidebar.sleepingWorkspaces.toggle',
  'sidebar.childWorkspaces.toggle',
  'sidebar.explorer.toggle',
  'sidebar.search.toggle',
  'sidebar.sourceControl.toggle',
  'sidebar.checks.toggle',
  'sidebar.ports.toggle',
  'floatingWorkspace.maximize',
  'tab.rename',
  'workspace.rename',
  'view.plugins',
  'worktree.quickOpen',
  'tab.openQuickCommandsMenu',
  'workspace.create',
  'workspace.openBoard',
  'view.tasks',
  'dashboard.toggle',
  'tab.previousRecent',
  'worktree.history.back',
  'worktree.history.forward',
  'voice.dictation',
  'zoom.in',
  'zoom.out',
  'zoom.reset'
])

export const WORKSPACE_TAB_SEQUENCE_ACTIONS = new Set<KeybindingActionId>([
  'tab.newTerminal',
  'tab.newBrowser',
  'tab.newBrowserSplitRight',
  'tab.newSimulator',
  'tab.newMarkdown',
  'tab.reopenClosed',
  'tab.close',
  'tab.closeAll',
  'tab.nextSameType',
  'tab.previousSameType',
  'tab.nextAllTypes',
  'tab.previousAllTypes',
  'tab.nextTerminal',
  'tab.previousTerminal',
  'tab.moveRight',
  'tab.moveLeft',
  'editor.save',
  'editor.toggleWordWrap',
  'editor.toggleChangesView'
])

export const FLOATING_UNSUPPORTED_TAB_ACTIONS = new Set<KeybindingActionId>([
  'tab.newBrowserSplitRight',
  'tab.newSimulator',
  'tab.closeAll'
])

/** Only offer sequences when a feature can execute the action without its original chord. */
export function supportsKeybindingSequence(actionId: KeybindingActionId): boolean {
  return (
    WINDOW_SEQUENCE_ACTION_IDS.has(actionId) ||
    WORKSPACE_TAB_SEQUENCE_ACTIONS.has(actionId) ||
    actionId.startsWith('plugin:') ||
    (DEFINITIONS_BY_ID.get(actionId)?.scope === 'terminal' &&
      actionId !== 'terminal.switchInputSource' &&
      actionId !== 'terminal.toggleNativeChat')
  )
}
