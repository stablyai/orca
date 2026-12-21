import { describe, expect, it } from 'vitest'
import { applyLayoutCommand } from '../workspace-layout-commands'
import { tabOrderAnchor, tabOrderMoves } from '../tab-groups/tab-order'
import type { LayoutCommand } from '../workspace-layout-command-types'
import { WS, build, testContext } from './workspace-layout-command.test-fixture'

function fourTabs() {
  const context = testContext()
  const create: LayoutCommand = { type: 'createTerminalTab', workspace: WS }
  const { model } = build(context, [create, create, create, create])
  const group = model.workspaces[WS]!.groups[0]!
  return { context, model, group }
}

describe('moveTabs', () => {
  it('applies a reorder as its moveTab steps in one model change', () => {
    const { context, model, group } = fourTabs()
    const to = group.tabOrder.toReversed()
    const steps = tabOrderMoves(group.tabOrder, to).map(({ tabId, index }) => ({
      tabId,
      index,
      afterTabId: tabOrderAnchor(to, index)
    }))
    expect(steps.length).toBeGreaterThan(1)
    const once = applyLayoutCommand(
      model,
      { type: 'moveTabs', workspace: WS, toGroupId: group.id, moves: steps },
      context
    )
    const stepwise = build(
      context,
      steps.map((step) => ({ type: 'moveTab', workspace: WS, toGroupId: group.id, ...step })),
      model
    )
    expect(once.ok && once.model.workspaces[WS]!.groups[0]!.tabOrder).toEqual(to)
    expect(once.ok && once.model).toEqual(stepwise.model)
  })

  it('refuses the whole reorder when one step is refused', () => {
    const { context, model, group } = fourTabs()
    const [first] = group.tabOrder
    const refused = applyLayoutCommand(
      model,
      {
        type: 'moveTabs',
        workspace: WS,
        toGroupId: group.id,
        moves: [
          { tabId: first!, index: 3 },
          { tabId: 'no-such-tab', index: 0 }
        ]
      },
      context
    )
    expect(refused).toEqual({ ok: false, code: 'tab_not_found' })
  })
})
