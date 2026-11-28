import { describe, expect, it } from 'vitest'
import { MoveTab } from '../../rpc-contract/session-tabs/session-tabs-schemas-params'
import { translateSessionTabMove, type MethodTranslation } from './old-client-method-translation'
import { terminalRowId } from './old-client-session-row-ids'
import { projectSessionTabs } from './old-client-session-tabs-projection'
import { build, testContext, WS } from '../commands/workspace-layout-command.test-fixture'
import type { LayoutCommand } from '../workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'

const NO_VIEW = { groups: {}, panes: {}, editorDrafts: {} }
const NO_FACTS = { tabLabels: {}, terminalRows: {}, browserTabs: {} }

/** Two terminal tabs and a browser tab in one group; the second terminal tab is pinned. */
function setup() {
  const ctx = testContext()
  const { model, results } = build(ctx, [
    { type: 'createTerminalTab', workspace: WS },
    { type: 'createTerminalTab', workspace: WS },
    { type: 'openBrowserTab', workspace: WS }
  ])
  const [first, second, browser] = results
  const pinned = build(
    ctx,
    [{ type: 'setTabProps', workspace: WS, tabId: second!.tabId!, isPinned: true }],
    model
  )
  return {
    ctx,
    model: pinned.model,
    tabA: first!.tabId!,
    leafA: first!.leafId!,
    tabB: second!.tabId!,
    leafB: second!.leafId!,
    browser: browser!.tabId!
  }
}

function commandsOf(translation: MethodTranslation): LayoutCommand[] {
  if (!translation.ok) {
    throw new Error(`refused: ${translation.code}`)
  }
  return translation.commands
}

describe('session.tabs.move translation', () => {
  function groupOrder(model: WorkspaceLayoutModel, groupId: string) {
    return model.workspaces[WS]!.groups.find((group) => group.id === groupId)!.tabOrder
  }

  /** Translates against the snapshot the client was shown, as the handler does today. */
  function move(model: WorkspaceLayoutModel, params: Record<string, unknown>) {
    const workspace = model.workspaces[WS]!
    const shown = projectSessionTabs(WS, workspace, NO_VIEW, NO_FACTS, false)
    return translateSessionTabMove(WS, workspace, shown, MoveTab.parse({ worktree: WS, ...params }))
  }

  it('turns a full reorder into the moves that produce it', () => {
    const { ctx, model, tabA, leafA, tabB, browser } = setup()
    const group = model.workspaces[WS]!.groups[0]!
    const commands = commandsOf(
      move(model, {
        tabId: browser,
        targetGroupId: group.id,
        kind: 'reorder',
        tabOrder: [browser, terminalRowId(tabA, leafA), tabB]
      })
    )
    expect(groupOrder(build(ctx, commands, model).model, group.id)).toEqual([browser, tabA, tabB])
    // Each step names the tab before its slot in the wanted order, so main places it there.
    expect(commands.map((command) => command.type === 'moveTab' && command.afterTabId)).toEqual(
      commands.map((command) =>
        command.type === 'moveTab' && command.index > 0
          ? [browser, tabA, tabB][command.index - 1]
          : null
      )
    )
  })

  it.each([
    ['a partial order', (ids: string[]) => ids.slice(1)],
    ['a repeated tab', (ids: string[]) => [ids[0]!, ids[0]!, ids[1]!]],
    ['an unknown tab', (ids: string[]) => [...ids.slice(0, 2), 'gone']]
  ])('refuses %s with invalid_tab_order, as today', (_, edit) => {
    const { model } = setup()
    const group = model.workspaces[WS]!.groups[0]!
    expect(
      move(model, {
        tabId: group.tabOrder[0],
        targetGroupId: group.id,
        kind: 'reorder',
        tabOrder: edit(group.tabOrder)
      })
    ).toEqual({ ok: false, code: 'invalid_tab_order' })
  })

  it("refuses a tab outside the reordered group and an unknown group with today's codes", () => {
    const { ctx, model, tabA, tabB } = setup()
    const sourceGroup = model.workspaces[WS]!.groups[0]!.id
    const splitOff = build(
      ctx,
      [
        {
          type: 'splitGroup',
          workspace: WS,
          tabId: tabB,
          besideGroupId: sourceGroup,
          direction: 'right'
        }
      ],
      model
    )
    const target = splitOff.results[0]!.groupId!
    expect(
      move(splitOff.model, {
        tabId: tabA,
        targetGroupId: target,
        kind: 'reorder',
        tabOrder: [tabB]
      })
    ).toEqual({ ok: false, code: 'invalid_tab_order' })
    expect(move(model, { tabId: tabA, targetGroupId: 'gone', kind: 'move-to-group' })).toEqual({
      ok: false,
      code: 'target_group_not_found'
    })
    expect(
      move(model, { tabId: 'gone', targetGroupId: sourceGroup, kind: 'move-to-group' })
    ).toEqual({ ok: false, code: 'tab_not_found' })
  })

  it('maps move-to-group (shown index to full index) and split', () => {
    const { model, tabA, browser } = setup()
    const workspace = model.workspaces[WS]!
    const groupId = workspace.groups[0]!.id
    const base = { tabId: browser, targetGroupId: groupId }
    expect(move(model, { ...base, kind: 'move-to-group' })).toEqual({
      ok: true,
      commands: [
        {
          type: 'moveTab',
          workspace: WS,
          toGroupId: groupId,
          tabId: browser,
          index: 3,
          afterTabId: workspace.groups[0]!.tabOrder[2]
        }
      ]
    })
    expect(move(model, { ...base, kind: 'move-to-group', index: 1 })).toEqual({
      ok: true,
      commands: [
        {
          type: 'moveTab',
          workspace: WS,
          toGroupId: groupId,
          tabId: browser,
          index: 1,
          afterTabId: workspace.groups[0]!.tabOrder[0]
        }
      ]
    })
    expect(move(model, { ...base, tabId: tabA, kind: 'split', splitDirection: 'down' })).toEqual({
      ok: true,
      commands: [
        {
          type: 'splitGroup',
          workspace: WS,
          tabId: tabA,
          besideGroupId: groupId,
          direction: 'down'
        }
      ]
    })
  })
})
