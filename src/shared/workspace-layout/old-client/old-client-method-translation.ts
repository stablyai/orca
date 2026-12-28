// COMPAT(session-tabs-clients): old session.tabs method params to layout commands; remove once no supported client (phone or older desktop) speaks session.tabs.
// Translate old method params to pure layout commands; handlers resolve selectors/handles, apply changes and shape compatible replies.

import type { RuntimeMobileSessionTabMove } from '../../remote-runtime/session-graph/runtime-session-contracts'
import { resolveSessionTabRow } from './old-client-session-tab-rows'
import { tabOrderAnchor } from '../tab-groups/tab-order'
import type { ProjectedSessionTabs } from './old-client-session-tabs-projection'
import type { LayoutCommand, LayoutRefusalCode } from '../workspace-layout-command-types'
import type { WorkspaceLayout } from '../workspace-layout-model'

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
