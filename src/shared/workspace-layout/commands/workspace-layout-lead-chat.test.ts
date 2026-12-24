import { describe, expect, it } from 'vitest'

import type { CommandOf, LayoutCommand } from '../workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'
import { build, testContext, WS } from './workspace-layout-command.test-fixture'
import { applyLayoutCommand } from '../workspace-layout-commands'
import '../persistence/workspace-layout-save'

const chat = (tabId: string, sessionId = `${tabId}-session`): CommandOf<'openAgentSessionTab'> => ({
  type: 'openAgentSessionTab',
  workspace: WS,
  tabId,
  sessionId,
  agent: 'claude'
})
const pin = (tabId: string, isPinned = true): LayoutCommand => ({
  type: 'setTabProps',
  workspace: WS,
  tabId,
  isPinned
})
const orders = (model: WorkspaceLayoutModel) =>
  model.workspaces[WS]!.groups.map((group) => group.tabOrder)

/** A bot's page: Home, then side chats A and B, then a terminal, in one group. */
function page(leadChatOf?: (workspace: string) => string | null) {
  const ctx = { ...testContext(), ...(leadChatOf ? { leadChatOf } : {}) }
  const { model } = build(ctx, [chat('home', 'home-session'), chat('a'), chat('b')])
  const terminal = build(ctx, [{ type: 'createTerminalTab', workspace: WS }], model)
  return { ctx, model: terminal.model, terminal: terminal.results[0]!.tabId! }
}

describe('setTabProps with a lead chat', () => {
  it("keeps a bot's Home first whichever tab a pin or unpin moves", () => {
    const { ctx, model, terminal } = page((workspace) => (workspace === WS ? 'home-session' : null))
    const pinnedB = build(ctx, [pin('b')], model).model
    expect(orders(pinnedB)).toEqual([['home', 'b', 'a', terminal]])
    const pinnedTerminal = build(ctx, [pin(terminal)], pinnedB).model
    expect(orders(pinnedTerminal)).toEqual([['home', 'b', terminal, 'a']])
    const unpinnedB = build(ctx, [pin('b', false)], pinnedTerminal).model
    expect(orders(unpinnedB)[0]![0]).toBe('home')
    expect(unpinnedB.workspaces[WS]!.tabs.find((tab) => tab.id === 'home')?.isPinned).not.toBe(true)
  })

  it('partitions by pins alone without one, so a pin lands ahead of an unpinned Home', () => {
    const { ctx, model, terminal } = page()
    expect(orders(build(ctx, [pin('b')], model).model)).toEqual([['b', 'home', 'a', terminal]])
  })

  it('never brings the lead chat into a group that does not hold it', () => {
    const { ctx, model, terminal } = page((workspace) =>
      workspace === WS ? 'elsewhere-session' : null
    )
    const groupId = model.workspaces[WS]!.groups[0]!.id
    const split = build(
      ctx,
      [
        {
          type: 'createEmptyGroup',
          workspace: WS,
          groupId: 'right',
          split: { besideGroupId: groupId, direction: 'right' }
        },
        { ...chat('elsewhere', 'elsewhere-session'), groupId: 'right' }
      ],
      model
    ).model
    expect(orders(build(ctx, [pin('b')], split).model)).toEqual([
      ['b', 'home', 'a', terminal],
      ['elsewhere']
    ])
  })
})

describe('tab folders with a lead chat', () => {
  it("refuses a bot's Home and drops one a folder already names", () => {
    const { ctx, model } = page((workspace) => (workspace === WS ? 'home-session' : null))
    const group = (tabIds: string[]): LayoutCommand => ({
      type: 'setTabFolder',
      workspace: WS,
      tabIds,
      folder: { name: 'F' }
    })
    expect(applyLayoutCommand(model, group(['home', 'a']), ctx)).toMatchObject({ ok: false })
    // Grouped before this window knew which chat is Home.
    const stale = build(testContext(), [group(['home', 'a'])], model).model
    expect(stale.workspaces[WS]!.groups[0]!.folders?.[0]?.tabIds).toEqual(['home', 'a'])
    const next = build(ctx, [pin('b')], stale).model
    expect(next.workspaces[WS]!.groups[0]!.folders?.[0]?.tabIds).toEqual(['a'])
  })
})
