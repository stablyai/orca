import { describe, expect, it } from 'vitest'
import { applyLayoutCommand } from '../workspace-layout-commands'
import type { LayoutCommand } from '../workspace-layout-command-types'
import { build, testContext, WS } from './workspace-layout-command.test-fixture'

function twoTabs() {
  const ctx = testContext()
  const { model, results } = build(ctx, [
    { type: 'createTerminalTab', workspace: WS },
    { type: 'createTerminalTab', workspace: WS }
  ])
  return { ctx, model, setup: results[0]!, other: results[1]! }
}

const closeSetup = (tabId: string): LayoutCommand => ({
  type: 'closeTabs',
  workspace: WS,
  tabIds: [tabId],
  refusePinned: true,
  autoCloseSetup: true
})

describe('closeTabs for a finished Setup tab', () => {
  it('closes it while another tab remains', () => {
    const { ctx, model, setup, other } = twoTabs()
    const reply = applyLayoutCommand(model, closeSetup(setup.tabId!), ctx)
    expect(reply.ok && reply.result.closed).toEqual([setup.tabId])
    expect(reply.ok && reply.model.workspaces[WS]!.tabs.map((tab) => tab.id)).toEqual([other.tabId])
  })

  it('keeps the tab that became the last one when the other tab closed first', () => {
    const { ctx, model, setup, other } = twoTabs()
    const afterOtherClosed = build(
      ctx,
      [{ type: 'closeTabs', workspace: WS, tabIds: [other.tabId!] }],
      model
    ).model
    const reply = applyLayoutCommand(afterOtherClosed, closeSetup(setup.tabId!), ctx)
    expect(reply.ok && reply.result).toMatchObject({
      closed: [],
      refused: [{ tabId: setup.tabId, code: 'setup_tab_kept' }]
    })
    expect(reply.ok && reply.model.workspaces[WS]!.tabs.map((tab) => tab.id)).toEqual([setup.tabId])
  })

  it('keeps the tab that was split after the finish was seen', () => {
    const { ctx, model, setup, other } = twoTabs()
    const split = build(
      ctx,
      [
        {
          type: 'splitPane',
          workspace: WS,
          tabId: setup.tabId!,
          leafId: setup.leafId!,
          direction: 'vertical'
        }
      ],
      model
    ).model
    const reply = applyLayoutCommand(split, closeSetup(setup.tabId!), ctx)
    expect(reply.ok && reply.result.refused).toEqual([
      { tabId: setup.tabId, code: 'setup_tab_kept' }
    ])
    expect(reply.ok && reply.model.workspaces[WS]!.tabs.map((tab) => tab.id)).toEqual([
      setup.tabId,
      other.tabId
    ])
  })
})
