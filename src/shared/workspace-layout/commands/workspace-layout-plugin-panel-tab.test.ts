import { describe, expect, it } from 'vitest'

import { layoutGroupsVisibility } from '../client-views/workspace-layout-client-visibility'
import { applyLayoutCommand } from '../workspace-layout-commands'
import type { CommandOf } from '../workspace-layout-command-types'
import { emptyLayoutBeside } from '../invariants/workspace-layout-model-rules'
import { projectSessionTabs } from '../old-client/old-client-session-tabs-projection'
import { loadWorkspaceLayout } from '../persistence/workspace-layout-load'
import { saveWorkspaceLayout } from '../persistence/workspace-layout-save'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'
import { tabSchema } from '../../workspace-session/workspace-session-tab-schemas'
import { build, testContext, WS } from './workspace-layout-command.test-fixture'

const BOARD = 'plugin:acme.board/board'
const OTHER_WS = 'repo-1::/Users/dev/other'

const openBoard = (
  fields: Partial<CommandOf<'openPluginPanelTab'>> = {}
): CommandOf<'openPluginPanelTab'> => ({
  type: 'openPluginPanelTab',
  workspace: WS,
  panelTabKey: BOARD,
  ...fields
})

const panelTabs = (model: WorkspaceLayoutModel, key = WS) =>
  model.workspaces[key]!.tabs.filter((tab) => tab.kind === 'plugin-panel')

describe('openPluginPanelTab', () => {
  it('adds one tab whose entity is the panel key, in the named group after the named tab', () => {
    const context = testContext()
    const terminals = build(context, [
      { type: 'createTerminalTab', workspace: WS },
      { type: 'createTerminalTab', workspace: WS }
    ])
    const group = terminals.model.workspaces[WS]!.groups[0]!
    const first = terminals.results[0]!.tabId!
    const { model, results } = build(
      context,
      [openBoard({ groupId: group.id, afterTabId: first })],
      terminals.model
    )
    const tabId = results[0]!.tabId!
    expect(panelTabs(model)).toEqual([
      expect.objectContaining({ id: tabId, kind: 'plugin-panel', entityId: BOARD })
    ])
    expect(model.workspaces[WS]!.groups[0]!.tabOrder).toEqual([
      first,
      tabId,
      terminals.results[1]!.tabId
    ])
  })

  it('uses the anchor group unless an explicit group takes precedence', () => {
    const context = testContext()
    const { model } = build(context, [
      { type: 'createTerminalTab', workspace: WS, tabId: 'a', groupId: 'first' },
      {
        type: 'createTerminalTab',
        workspace: WS,
        tabId: 'b',
        groupId: 'second',
        split: { besideGroupId: 'first', direction: 'right' }
      }
    ])
    const open = (groupId?: string) =>
      build(
        context,
        [openBoard({ tabId: 'panel', afterTabId: 'b', groupId })],
        model
      ).model.workspaces[WS]!.groups.map((group) => group.tabOrder)
    expect(open()).toEqual([['a'], ['b', 'panel']])
    expect(open('first')).toEqual([['a', 'panel'], ['b']])
    const stale = openBoard({ groupId: 'removed', afterTabId: 'b' })
    expect(applyLayoutCommand(model, stale, context)).toMatchObject({
      ok: false,
      code: 'group_not_found'
    })
  })

  it('answers with the tab the workspace already has for that panel and adds none', () => {
    const context = testContext()
    const opened = build(context, [openBoard()])
    const tabId = opened.results[0]!.tabId!
    const again = applyLayoutCommand(opened.model, openBoard(), context)
    const drawnAgain = applyLayoutCommand(
      opened.model,
      openBoard({ tabId: 'tab-other', groupId: 'removed' }),
      context
    )
    expect(again.ok && again.result.tabId).toBe(tabId)
    expect(again.ok && panelTabs(again.model)).toHaveLength(1)
    expect(drawnAgain.ok && drawnAgain.result.tabId).toBe(tabId)
    expect(drawnAgain.ok && drawnAgain.model).toBe(opened.model)
    const split = applyLayoutCommand(
      opened.model,
      openBoard({ groupId: 'new', split: { besideGroupId: 'removed', direction: 'down' } }),
      context
    )
    expect(split.ok && split.result).toEqual({ tabId })
    expect(split.ok && split.model).toBe(opened.model)
  })

  it('keeps another window’s panel tab in its own group when opening the same panel', () => {
    const context = testContext()
    const first = build(context, [openBoard({ tabId: 'original', groupId: 'other-window' })])
    const visibility = layoutGroupsVisibility(first.model.workspaces[WS]!, new Set())
    const replay = applyLayoutCommand(first.model, openBoard({ tabId: 'original' }), {
      ...context,
      visibility
    })
    expect(replay).toMatchObject({ ok: false, code: 'tab_exists' })
    const { model } = build(
      { ...context, visibility },
      [openBoard({ tabId: 'new', groupId: 'here' })],
      first.model
    )
    expect(model.workspaces[WS]!.groups.map(({ id, tabOrder }) => [id, tabOrder])).toEqual([
      ['other-window', ['original']],
      ['here', ['new']]
    ])
  })

  it('refuses the entire fold if the second receiver disappeared', () => {
    const context = testContext()
    const notes = 'plugin:acme.board/notes'
    const first = build(context, [openBoard({ tabId: 'kept', groupId: 'other' })])
    const visibility = layoutGroupsVisibility(first.model.workspaces[WS]!, new Set())
    const { model } = build(
      { ...context, visibility },
      [
        openBoard({ tabId: 'board', groupId: 'here' }),
        openBoard({ tabId: 'notes', groupId: 'here', panelTabKey: notes })
      ],
      first.model
    )
    const result = applyLayoutCommand(
      model,
      {
        type: 'closeTabs',
        workspace: WS,
        tabIds: ['board', 'notes'],
        panelTransfer: {
          moves: [],
          folds: [
            { tabId: 'board', keepId: 'kept', key: BOARD },
            { tabId: 'notes', keepId: 'gone', key: notes }
          ]
        }
      },
      context
    )
    expect(result).toMatchObject({ ok: false, code: 'group_set_changed' })
    expect(panelTabs(model).map((tab) => tab.id)).toEqual(['kept', 'board', 'notes'])
  })

  it('refuses an id another tab holds and a key that names no panel', () => {
    const context = testContext()
    const terminal = build(context, [{ type: 'createTerminalTab', workspace: WS }])
    const taken = applyLayoutCommand(
      terminal.model,
      openBoard({ tabId: terminal.results[0]!.tabId! }),
      context
    )
    const unnamed = applyLayoutCommand(
      terminal.model,
      openBoard({ panelTabKey: 'plugin:not a key' }),
      context
    )
    expect(taken.ok ? 'applied' : taken.code).toBe('tab_exists')
    expect(unnamed.ok ? 'applied' : unnamed.code).toBe('invalid_params')
  })

  it('only persists panel ids allowed by the manifest', () => {
    const context = testContext()
    const key = (id: string) => `plugin:acme.board/${id}`
    const { model } = build(context, [openBoard({ panelTabKey: key('a'.repeat(64)) })])
    for (const id of ['a'.repeat(65), 'constructor']) {
      const result = applyLayoutCommand(model, openBoard({ panelTabKey: key(id) }), context)
      expect(result).toMatchObject({ ok: false, code: 'invalid_params' })
    }
  })

  it('gives a second workspace its own tab of the same panel', () => {
    const context = testContext()
    const { model, results } = build(context, [openBoard(), openBoard({ workspace: OTHER_WS })])
    expect(panelTabs(model).map((tab) => tab.id)).toEqual([results[0]!.tabId])
    expect(panelTabs(model, OTHER_WS).map((tab) => tab.id)).toEqual([results[1]!.tabId])
    expect(results[0]!.tabId).not.toBe(results[1]!.tabId)
  })

  it('is saved as a tab the session schema reads, and loads back in the same place', () => {
    const context = testContext()
    const { model, results } = build(context, [
      { type: 'createTerminalTab', workspace: WS },
      openBoard(),
      { type: 'createTerminalTab', workspace: WS }
    ])
    const saved = saveWorkspaceLayout({ ...emptyLayoutBeside(), layout: model })
    const savedPanel = saved.unifiedTabs?.[WS]?.find((tab) => tab.contentType === 'plugin-panel')
    expect(savedPanel).toMatchObject({ id: results[1]!.tabId, entityId: BOARD })
    expect(tabSchema.safeParse(savedPanel).success).toBe(true)

    let minted = 0
    const loaded = loadWorkspaceLayout(model.hostId, saved, {
      mintId: () => `reload-${++minted}`,
      mintLeafId: () => `reload-leaf-${++minted}`
    })
    expect(loaded.changes).toEqual([])
    expect(loaded.layout.workspaces[WS]!.groups[0]!.tabOrder).toEqual(
      results.map((result) => result!.tabId)
    )
    expect(panelTabs(loaded.layout)).toEqual([
      expect.objectContaining({ id: results[1]!.tabId, kind: 'plugin-panel', entityId: BOARD })
    ])
  })

  it('is left out of the rows an old client is sent, which keep the other tabs', () => {
    const context = testContext()
    const { model, results } = build(context, [
      { type: 'createTerminalTab', workspace: WS },
      openBoard()
    ])
    const projected = projectSessionTabs(
      WS,
      model.workspaces[WS]!,
      { groups: {}, panes: {}, editorDrafts: {} },
      { tabLabels: {}, terminalRows: {}, browserTabs: {} },
      false
    )
    expect(projected.tabs.map((row) => row.type)).toEqual(['terminal'])
    expect(JSON.stringify(projected)).not.toContain(results[1]!.tabId!)
  })
})
