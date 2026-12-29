import type { CommandOf, LayoutContext } from '../workspace-layout-command-types'
import { paneKeyOf, type WorkspaceLayoutModel } from '../workspace-layout-model'
import { isTerminalLeafMoveRequest } from '../terminal-topology/terminal-leaf-move'
import {
  terminalPaneLaunch,
  withAddedPaneLaunch,
  withoutPaneLaunch
} from '../terminal-topology/terminal-pane-launch'
import {
  insertLeafBeside,
  layoutContainsLeafId,
  removeLayoutLeaf
} from '../terminal-topology/terminal-pane-tree'
import {
  applied,
  findTerminal,
  refuse,
  replaceTab,
  type Applied
} from './workspace-layout-command-steps'
import { removeTabFromWorkspace, withWorkspace } from './workspace-layout-removal'

/** Only membership changes. Closing the old pane would retire its terminal and resume records. */
export function movePaneToTab(
  model: WorkspaceLayoutModel,
  command: CommandOf<'movePaneToTab'>,
  context: LayoutContext
): Applied {
  const { workspace, leafId, targetLeafId, targetTabId, side } = command
  const current = model.workspaces[workspace]!
  const source = findTerminal(current, command.tabId)
  const target = findTerminal(current, targetTabId)
  if (!source?.panes.root || !target?.panes.root) {
    return refuse('tab_not_found')
  }
  if (source.entityId === target.entityId || leafId === targetLeafId) {
    return refuse('same_pane')
  }
  if (
    !layoutContainsLeafId(source.panes.root, leafId) ||
    !layoutContainsLeafId(target.panes.root, targetLeafId)
  ) {
    return refuse('pane_not_found')
  }
  if (layoutContainsLeafId(target.panes.root, leafId)) {
    return refuse('pane_in_other_tab')
  }
  const ptyId = current.leaves?.[leafId]?.ptyId
  if (
    !ptyId ||
    ptyId !== command.expectedPtyId ||
    context.isBindingLive?.(paneKeyOf(source.entityId, leafId), ptyId) === false
  ) {
    return refuse('pty_mismatch')
  }
  if (
    !isTerminalLeafMoveRequest({
      worktreeId: workspace,
      sourceTabId: source.entityId,
      targetTabId: target.entityId,
      leafId,
      ptyId
    })
  ) {
    return refuse('invalid_params')
  }
  const movingChat = source.panes.chatLeafId === leafId
  if (movingChat && (target.panes.chatLeafId || target.viewMode === 'chat')) {
    return refuse('pane_structure_changed')
  }
  const remaining = removeLayoutLeaf(source.panes.root, leafId)
  if (!remaining && source.isPinned) {
    return refuse('last_pane')
  }
  const { launchAgentCopy } = terminalPaneLaunch(source.terminal, leafId, !remaining)
  const without = remaining
    ? replaceTab(current, {
        ...source,
        ...(movingChat && { viewMode: 'terminal' }),
        terminal: withoutPaneLaunch(source.terminal, leafId),
        panes: movingChat ? { root: remaining } : { ...source.panes, root: remaining }
      })
    : removeTabFromWorkspace(current, source.id)
  const moved = replaceTab(without, {
    ...target,
    ...(movingChat && { viewMode: 'chat' }),
    terminal: withAddedPaneLaunch(target.terminal, target.panes.root, leafId, launchAgentCopy),
    panes: {
      ...target.panes,
      root: insertLeafBeside(target.panes.root, targetLeafId, leafId, side),
      ...(movingChat && { chatLeafId: leafId })
    }
  })
  return applied(withWorkspace(model, workspace, moved), {
    tabId: target.entityId,
    leafId,
    ptyId,
    tabClosed: !remaining
  })
}
