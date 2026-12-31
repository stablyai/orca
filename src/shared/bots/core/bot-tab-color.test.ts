import { describe, expect, it } from 'vitest'
import { BotSchema, partitionPersistedBots } from '../../bot-types'
import { applyBotUpdates, BotCreate, BotUpdate } from '../../rpc-contract/bots-params'
import { SetTabProps } from '../../rpc-contract/session-tabs/session-tabs-schemas-params'
import { buildWorkspaceLayoutPaneCommands } from '../../rpc-contract/workspace-layout/workspace-layout-pane-commands'
import { makeTestBot } from './bot.test-fixture'

describe('bot tabColor schema and update round-trip', () => {
  it('defaults tabColor to unset when omitted on persisted bots', () => {
    const bot = makeTestBot()
    const parsed = BotSchema.parse(bot)
    expect(parsed.tabColor).toBeUndefined()
  })

  it('normalizes valid hex tabColor on BotSchema read and ignores invalid stored values safely', () => {
    const shorthand = BotSchema.parse({ ...makeTestBot(), tabColor: '#ABC' })
    expect(shorthand.tabColor).toBe('#aabbcc')

    const upper = BotSchema.parse({ ...makeTestBot(), tabColor: '#FF6600' })
    expect(upper.tabColor).toBe('#ff6600')

    const { bots, unreadable } = partitionPersistedBots(
      [{ ...makeTestBot({ id: 'bot-bad-color' }), tabColor: '#fff; background: red' }],
      []
    )
    expect(unreadable).toEqual([])
    expect(bots).toHaveLength(1)
    expect(bots[0]?.tabColor).toBeUndefined()
  })

  it('validates and normalizes tabColor in BotCreate and BotUpdate RPC schemas', () => {
    const created = BotCreate.parse({ name: 'Design bot', tabColor: '#ABC' })
    expect(created.tabColor).toBe('#aabbcc')
    expect(BotCreate.safeParse({ name: 'Design bot', tabColor: 'red' }).success).toBe(false)

    const updated = BotUpdate.parse({ botId: 'bot-1', updates: { tabColor: '#FF6600' } })
    expect(updated.updates.tabColor).toBe('#ff6600')

    const clearedNull = BotUpdate.parse({ botId: 'bot-1', updates: { tabColor: null } })
    expect(clearedNull.updates.tabColor).toBeNull()

    const clearedEmpty = BotUpdate.parse({ botId: 'bot-1', updates: { tabColor: '' } })
    expect(clearedEmpty.updates.tabColor).toBeNull()

    for (const bad of ['red', '#12345', 'rgb(0,0,0)', '#fff; background: red', '   ']) {
      expect(BotUpdate.safeParse({ botId: 'bot-1', updates: { tabColor: bad } }).success).toBe(
        false
      )
    }
  })

  it('persists, preserves across partial updates, and clears tabColor in applyBotUpdates', () => {
    const initial = makeTestBot()
    const colored = applyBotUpdates(initial, { tabColor: '#ABC' })
    expect(colored.tabColor).toBe('#aabbcc')

    // Partial unrelated update preserves existing tabColor.
    const renamed = applyBotUpdates(colored, { name: 'Renamed', paused: true })
    expect(renamed.tabColor).toBe('#aabbcc')
    expect(renamed.name).toBe('Renamed')
    expect(renamed.paused).toBe(true)

    // Explicit clear removes tabColor cleanly.
    const cleared = applyBotUpdates(renamed, { tabColor: null })
    expect(cleared.tabColor).toBeUndefined()
    expect('tabColor' in cleared).toBe(false)

    const recolored = applyBotUpdates(cleared, { tabColor: '#FF6600' })
    expect(recolored.tabColor).toBe('#ff6600')

    const clearedByEmpty = applyBotUpdates(recolored, { tabColor: '' })
    expect(clearedByEmpty.tabColor).toBeUndefined()
    expect('tabColor' in clearedByEmpty).toBe(false)
  })
})

describe('session tab color RPC validation', () => {
  it('validates and normalizes custom hex in SetTabProps and SetTabPropsCommand', () => {
    expect(SetTabProps.parse({ worktree: 'wt-1', tabId: 'tab-1', color: '#ABC' }).color).toBe(
      '#aabbcc'
    )
    expect(SetTabProps.parse({ worktree: 'wt-1', tabId: 'tab-1', color: '#FF6600' }).color).toBe(
      '#ff6600'
    )
    expect(SetTabProps.parse({ worktree: 'wt-1', tabId: 'tab-1', color: null }).color).toBeNull()

    for (const bad of ['red', '#12345', 'rgb(0,0,0)', '#fff; background: red', '']) {
      expect(SetTabProps.safeParse({ worktree: 'wt-1', tabId: 'tab-1', color: bad }).success).toBe(
        false
      )
    }

    const { SetTabPropsCommand } = buildWorkspaceLayoutPaneCommands()
    expect(
      SetTabPropsCommand.parse({
        type: 'setTabProps',
        workspace: 'wt-1',
        tabId: 'tab-1',
        color: '#ABC'
      }).color
    ).toBe('#aabbcc')
    expect(
      SetTabPropsCommand.safeParse({
        type: 'setTabProps',
        workspace: 'wt-1',
        tabId: 'tab-1',
        color: '#fff; background: red'
      }).success
    ).toBe(false)
  })
})
