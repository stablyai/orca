// COMPAT(layout-owner): old session.tabs method params to layout commands; remove once no supported client (phone or older desktop) speaks session.tabs.
// Translate old method params to pure layout commands; handlers resolve selectors/handles, apply changes and shape compatible replies.

import type { RuntimeMobileSessionTabMove } from '../../remote-runtime/session-graph/runtime-session-contracts'
import { isTerminalLeafId } from '../stable-pane-id'
import { isValidHostTerminalTabId } from '../terminal-surfaces/terminal-tab-id'
import { resolveSessionTabRow } from './old-client-session-tab-rows'
import { tabOrderAnchor } from '../tab-groups/tab-order'
import {
  collectLayoutLeafIdsInOrder,
  layoutContainsLeafId
} from '../terminal-topology/terminal-pane-tree'
import type { ProjectedSessionTabs } from './old-client-session-tabs-projection'
import type { LayoutCommand, LayoutRefusalCode } from '../workspace-layout-command-types'
import {
  paneKeyOf,
  type WorkspaceLayout,
  type WorkspaceLayoutModel
} from '../workspace-layout-model'

/** Preserve session.tabs.move error codes for older clients. */
export type SessionTabMoveErrorCode =
  | 'tab_not_found'
  | 'target_group_not_found'
  | 'invalid_tab_order'

export type MethodTranslation =
  | { ok: true; commands: LayoutCommand[] }
  | { ok: false; code: LayoutRefusalCode | SessionTabMoveErrorCode }

const to = (...commands: LayoutCommand[]): MethodTranslation => ({ ok: true, commands })
const refused = (code: LayoutRefusalCode | SessionTabMoveErrorCode): MethodTranslation => ({
  ok: false,
  code
})

/** Honor older desktops’ drawn tab/leaf IDs: start existing panes, split new panes into existing tabs, or create unused tabs.
 * Mint missing/malformed IDs like allocateTerminalPaneIdentity. */
export function translateTerminalCreate(
  model: WorkspaceLayoutModel,
  workspaceKey: string,
  params: { tabId?: string; leafId?: string; title?: string }
): MethodTranslation {
  const create = (ids: { tabId?: string; leafId?: string }): MethodTranslation =>
    to({
      type: 'createTerminalTab',
      workspace: workspaceKey,
      ...ids,
      ...(params.title ? { title: params.title } : {})
    })
  const tabId = params.tabId?.trim()
  const { leafId } = params
  if (!tabId || !isValidHostTerminalTabId(tabId) || !leafId || !isTerminalLeafId(leafId)) {
    return create({})
  }
  const workspace = model.workspaces[workspaceKey]
  const target = workspace ? resolveSessionTabRow(workspace, tabId)?.tab : undefined
  if (target && target.kind !== 'terminal') {
    return refused('invalid_params')
  }
  if (target && layoutContainsLeafId(target.panes.root, leafId)) {
    return to({
      type: 'startPane',
      workspace: workspaceKey,
      paneKey: paneKeyOf(target.entityId, leafId)
    })
  }
  // Pane ids are unique in the partition: one named elsewhere is not this pane.
  if (paneIdInUse(model, leafId)) {
    return refused('invalid_params')
  }
  if (!target) {
    return create({ tabId, leafId })
  }
  // The desktop later sends updatePaneLayout to move this pane to its drawn position.
  const besideLeafId = collectLayoutLeafIdsInOrder(target.panes.root).at(-1)
  return besideLeafId
    ? to({
        type: 'splitPane',
        workspace: workspaceKey,
        tabId: target.id,
        leafId: besideLeafId,
        direction: 'vertical',
        newLeafId: leafId
      })
    : refused('pane_not_found')
}

function paneIdInUse(model: WorkspaceLayoutModel, leafId: string): boolean {
  return Object.values(model.workspaces).some((workspace) =>
    workspace.tabs.some(
      (tab) => tab.kind === 'terminal' && layoutContainsLeafId(tab.panes.root, leafId)
    )
  )
}

/** Validate reorders against the client’s projected group and retain unseen tabs’ places, then translate to moves. */
export function translateSessionTabMove(
  workspaceKey: string,
  workspace: WorkspaceLayout,
  projected: Pick<ProjectedSessionTabs, 'tabGroups'>,
  params: RuntimeMobileSessionTabMove
): MethodTranslation {
  const shownTabIds = new Set(
    (projected.tabGroups ?? []).flatMap((group) => toTabIds(workspace, group.tabOrder))
  )
  const tab = resolveSessionTabRow(workspace, params.tabId)?.tab
  if (!tab || !shownTabIds.has(tab.id)) {
    return refused('tab_not_found')
  }
  const shown = projected.tabGroups?.find((group) => group.id === params.targetGroupId)
  const target = workspace.groups.find((group) => group.id === params.targetGroupId)
  if (!shown || !target) {
    return refused('target_group_not_found')
  }
  const on = { workspace: workspaceKey, toGroupId: target.id }
  if (params.kind === 'split') {
    return to({
      type: 'splitGroup',
      workspace: workspaceKey,
      tabId: tab.id,
      besideGroupId: target.id,
      direction: params.splitDirection
    })
  }
  const shownOrder = toTabIds(workspace, shown.tabOrder)
  if (params.kind === 'move-to-group') {
    const rowCount = shown.tabOrder.length
    const shownIndex = Math.max(0, Math.min(params.index ?? rowCount, rowCount))
    // Place before the next projected row main holds; pre-frame window-only rows anchor nothing. Past the end appends.
    const before = toTabIds(workspace, shown.tabOrder.slice(shownIndex))[0]
    const index = before === undefined ? target.tabOrder.length : target.tabOrder.indexOf(before)
    return to({
      ...on,
      type: 'moveTab',
      tabId: tab.id,
      index,
      afterTabId: tabOrderAnchor(target.tabOrder, index)
    })
  }
  // A row main holds no tab for (one drawn before main's frame) is named once, and keeps no place.
  const unheld = (rowIds: readonly string[]) =>
    rowIds.filter((rowId) => !resolveSessionTabRow(workspace, rowId))
  const shownUnheld = new Set(unheld(shown.tabOrder))
  const sentUnheld = unheld(params.tabOrder)
  if (
    sentUnheld.length !== shownUnheld.size ||
    new Set(sentUnheld).size !== sentUnheld.length ||
    sentUnheld.some((rowId) => !shownUnheld.has(rowId))
  ) {
    return refused('invalid_tab_order')
  }
  const sent = toTabIds(workspace, params.tabOrder)
  if (
    sent.length !== shownOrder.length ||
    new Set(sent).size !== sent.length ||
    sent.some((id) => !shownOrder.includes(id)) ||
    !sent.includes(tab.id)
  ) {
    return refused('invalid_tab_order')
  }
  const shownSet = new Set(shownOrder)
  let next = 0
  const wanted = target.tabOrder.map((id) => (shownSet.has(id) ? sent[next++]! : id))
  const order = [...target.tabOrder]
  const commands: LayoutCommand[] = []
  wanted.forEach((id, index) => {
    if (order[index] !== id) {
      order.splice(order.indexOf(id), 1)
      order.splice(index, 0, id)
      commands.push({
        ...on,
        type: 'moveTab',
        tabId: id,
        index,
        afterTabId: tabOrderAnchor(wanted, index)
      })
    }
  })
  return to(...commands)
}

function toTabIds(workspace: WorkspaceLayout, rowIds: readonly string[]): string[] {
  return rowIds.flatMap((rowId) => {
    const id = resolveSessionTabRow(workspace, rowId)?.tab.id
    return id ? [id] : []
  })
}
