import { describe, expect, it } from 'vitest'
import { applyLayoutCommand } from '../workspace-layout-commands'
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
