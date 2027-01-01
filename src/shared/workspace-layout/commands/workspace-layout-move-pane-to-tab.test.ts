import { expect, it } from 'vitest'
import '../persistence/workspace-layout-save'
import { terminalPaneLaunch } from '../terminal-topology/terminal-pane-launch'
import type { LayoutTerminalCreation, WorkspaceLayoutModel } from '../workspace-layout-model'
import { leafIdsOf } from './workspace-layout-command-steps'
import { build, terminalTab, testContext, WS } from './workspace-layout-command.test-fixture'

const gateway = { launchAgent: 'codex' as const, launchAgentCopy: 'codex.gateway' }
const other = { launchAgent: 'claude' as const, launchAgentCopy: 'claude.other' }
const standard = { launchAgent: 'claude' as const }

/** A tab started as `moving` with a shell beside it, and a one-pane tab started as `target`. */
function setup(moving: LayoutTerminalCreation, target: LayoutTerminalCreation) {
  const ctx = testContext()
  const created = build(ctx, [
    { type: 'createTerminalTab', workspace: WS, creation: moving },
    { type: 'createTerminalTab', workspace: WS, creation: target }
  ])
  const [from, to] = created.results.map(({ tabId, leafId }) => ({
    tabId: tabId!,
    leafId: leafId!
  }))
  const split = build(
    ctx,
    [{ type: 'splitPane', workspace: WS, ...from!, direction: 'vertical' }],
    created.model
  )
  const shell = split.results[0]!.leafId!
  const close = (model: WorkspaceLayoutModel, tabId: string, leafId: string) =>
    build(ctx, [{ type: 'closePane', workspace: WS, tabId, leafId }], model).model
  const move = (model: WorkspaceLayoutModel, leafId: string) => {
    const workspace = model.workspaces[WS]!
    const leaves = { ...workspace.leaves, [leafId]: { ptyId: 'pty-moved' } }
    const bound = { ...model, workspaces: { ...model.workspaces, [WS]: { ...workspace, leaves } } }
    return build(
      ctx,
      [
        {
          type: 'movePaneToTab',
          workspace: WS,
          tabId: from!.tabId,
          leafId,
          expectedPtyId: 'pty-moved',
          targetTabId: to!.tabId,
          targetLeafId: to!.leafId,
          side: 'right'
        }
      ],
      bound
    ).model
  }
  const launch = (model: WorkspaceLayoutModel, tabId: string, leafId: string) => {
    const tab = terminalTab(model, tabId)
    expect(leafIdsOf(tab)).toContain(leafId)
    return terminalPaneLaunch(tab.terminal, leafId, tab.panes.root?.type === 'leaf')
  }
  return { model: split.model, from: from!, to: to!, shell, close, move, launch }
}

it.each([
  ['a shell', {}],
  ["a standard agent's", standard],
  ["another copy's", other]
])('takes a copy along into %s tab, whichever pane closes there', (_name, target) => {
  const { model, from, to, shell, close, move, launch } = setup(gateway, target)
  const moved = move(model, from.leafId)
  expect(launch(moved, to.tabId, from.leafId)).toEqual(gateway)
  expect(launch(close(moved, to.tabId, to.leafId), to.tabId, from.leafId)).toEqual(gateway)
  expect(launch(close(moved, to.tabId, from.leafId), to.tabId, to.leafId)).toEqual(target)
  expect(launch(moved, from.tabId, shell)).toEqual({})
})

it('takes the copy along when its tab closes behind it', () => {
  const { model, from, to, shell, close, move, launch } = setup(gateway, {})
  const moved = move(close(model, from.tabId, shell), from.leafId)
  expect(moved.workspaces[WS]!.tabs.map((tab) => tab.id)).toEqual([to.tabId])
  expect(launch(close(moved, to.tabId, to.leafId), to.tabId, from.leafId)).toEqual(gateway)
})

it('does not lend the copy of a tab saved without pane copies to a shell moved in', () => {
  const { model, to, shell, close, move, launch } = setup({}, gateway)
  delete terminalTab(model, to.tabId).terminal.launchAgentCopiesByLeafId
  const moved = move(model, shell)
  expect(launch(moved, to.tabId, to.leafId)).toEqual(gateway)
  expect(launch(close(moved, to.tabId, to.leafId), to.tabId, shell)).toEqual({})
})

it.each([{}, standard])(
  'leaves tabs without a copy as they were when a shell moves (%o)',
  (own) => {
    const { model, from, to, shell, move } = setup(own, standard)
    const moved = move(model, shell)
    for (const { tabId } of [from, to]) {
      expect(terminalTab(moved, tabId).terminal).toEqual(terminalTab(model, tabId).terminal)
    }
  }
)
