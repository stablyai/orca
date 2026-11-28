import { describe, expect, it } from 'vitest'
import { MoveTab } from '../../rpc-contract/session-tabs/session-tabs-schemas-params'
import { TerminalCreateParams } from '../../rpc-contract/terminal/terminal-unary-params'
import {
  translateSessionTabMove,
  translateTerminalCreate,
  type MethodTranslation
} from './old-client-method-translation'
import { translateUpdatePaneLayout } from './old-client-pane-layout-translation'
import { terminalRowId } from './old-client-session-row-ids'
import { projectSessionTabs } from './old-client-session-tabs-projection'
import {
  build,
  terminalTab,
  testContext,
  WS
} from '../commands/workspace-layout-command.test-fixture'
import type { LayoutCommand } from '../workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'

const NEW_LEAF = '99999999-9999-4999-8999-999999999999'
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

/** `terminal.create` as an old desktop's pane transport sends it, parsed as today. */
function createParams(fields: { tabId?: string; leafId?: string; title?: string }) {
  return TerminalCreateParams.parse({
    worktree: `id:${WS}`,
    focus: false,
    presentation: 'background',
    ...fields
  })
}

describe('translateTerminalCreate', () => {
  it('starts a pane the model already has', () => {
    const { model, tabA, leafA } = setup()
    expect(
      translateTerminalCreate(model, WS, createParams({ tabId: tabA, leafId: leafA }))
    ).toEqual({
      ok: true,
      commands: [{ type: 'startPane', workspace: WS, paneKey: `${tabA}:${leafA}` }]
    })
  })

  it('splits a tab the model has for a pane it does not, keeping the sent pane id', () => {
    const { ctx, model, tabA, leafA } = setup()
    const commands = commandsOf(
      translateTerminalCreate(model, WS, createParams({ tabId: tabA, leafId: NEW_LEAF }))
    )
    expect(commands).toEqual([
      {
        type: 'splitPane',
        workspace: WS,
        tabId: tabA,
        leafId: leafA,
        direction: 'vertical',
        newLeafId: NEW_LEAF
      }
    ])
    expect(terminalTab(build(ctx, commands, model).model, tabA).panes.root).toEqual({
      type: 'split',
      direction: 'vertical',
      first: { type: 'leaf', leafId: leafA },
      second: { type: 'leaf', leafId: NEW_LEAF }
    })
  })

  it('places the new pane where the desktop drew it once its tree arrives', () => {
    const { ctx, model, tabA, leafA } = setup()
    const split = build(
      ctx,
      commandsOf(
        translateTerminalCreate(model, WS, createParams({ tabId: tabA, leafId: NEW_LEAF }))
      ),
      model
    ).model
    // The desktop split down, not right.
    const drawn = {
      type: 'split' as const,
      direction: 'horizontal' as const,
      ratio: 0.5,
      first: { type: 'leaf' as const, leafId: leafA },
      second: { type: 'leaf' as const, leafId: NEW_LEAF }
    }
    const translation = translateUpdatePaneLayout(
      WS,
      split.workspaces[WS]!,
      terminalTab(split, tabA),
      {
        root: drawn
      }
    )
    expect(translation.structureRefused).toBe(false)
    expect(terminalTab(build(ctx, translation.commands, split).model, tabA).panes.root).toEqual(
      drawn
    )
  })

  it('creates a tab with unused ids', () => {
    const { model } = setup()
    expect(
      translateTerminalCreate(
        model,
        WS,
        createParams({ tabId: 'tab-new', leafId: NEW_LEAF, title: 'api' })
      )
    ).toEqual({
      ok: true,
      commands: [
        {
          type: 'createTerminalTab',
          workspace: WS,
          tabId: 'tab-new',
          leafId: NEW_LEAF,
          title: 'api'
        }
      ]
    })
  })

  it.each([
    ['no ids (CLI, orchestration)', {}],
    ['a tab id alone', { tabId: 'tab-new' }],
    ['a pane id that is not a UUID', { tabId: 'tab-new', leafId: 'pane:1' }],
    ['a web surface tab id', { tabId: 'web-terminal-surface-1', leafId: NEW_LEAF }]
  ])('mints ids for %s, as allocateTerminalPaneIdentity does', (_, fields) => {
    const { model } = setup()
    expect(translateTerminalCreate(model, WS, createParams(fields))).toEqual({
      ok: true,
      commands: [{ type: 'createTerminalTab', workspace: WS }]
    })
  })

  it('refuses a pane id another tab holds, and a tab id that is not a terminal', () => {
    const { model, tabA, leafB, browser } = setup()
    expect(
      translateTerminalCreate(model, WS, createParams({ tabId: tabA, leafId: leafB }))
    ).toEqual({
      ok: false,
      code: 'invalid_params'
    })
    expect(
      translateTerminalCreate(model, WS, createParams({ tabId: 'tab-new', leafId: leafB }))
    ).toEqual({ ok: false, code: 'invalid_params' })
    expect(
      translateTerminalCreate(model, WS, createParams({ tabId: browser, leafId: NEW_LEAF }))
    ).toEqual({ ok: false, code: 'invalid_params' })
  })

  it('creates into a workspace the model does not have yet', () => {
    const { model } = setup()
    expect(
      translateTerminalCreate(
        model,
        'repo-2::/w',
        createParams({ tabId: 'tab-new', leafId: NEW_LEAF })
      )
    ).toEqual({
      ok: true,
      commands: [
        { type: 'createTerminalTab', workspace: 'repo-2::/w', tabId: 'tab-new', leafId: NEW_LEAF }
      ]
    })
  })
})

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
