import { describe, expect, it } from 'vitest'
import { BotSchema } from './bot-record-schemas'
import { makeTestBot } from './bot.test-fixture'
import { BotCreate, BotUpdate } from '../../rpc-contract/bots-lifecycle-params'
import {
  botAccessAdvice,
  botAccessConfirm,
  botPermissionNotes,
  botStartingPermission
} from '../access/bot-access-reach'
import { botAutomationSetup, botOnSetup } from '../settings/bot-agent-setup'

describe("a bot's Don't ask permission", () => {
  it('is kept by the bot record, create and update schemas', () => {
    const bot = makeTestBot({
      agent: 'claude',
      permissionMode: 'dont-ask',
      homePermissionFollowed: { 'home-chat': 'dont-ask' }
    })
    expect(BotSchema.parse(bot)).toMatchObject({
      permissionMode: 'dont-ask',
      homePermissionFollowed: { 'home-chat': 'dont-ask' }
    })
    expect(
      BotCreate.safeParse({ name: 'Aide', agent: 'claude', permissionMode: 'dont-ask' }).success
    ).toBe(true)
    expect(
      BotUpdate.safeParse({ botId: bot.id, updates: { permissionMode: 'dont-ask' } }).success
    ).toBe(true)
  })

  it("starts Claude conversations in Don't ask and falls back to Ask on another agent", () => {
    expect(botStartingPermission({ agent: 'claude', permissionMode: 'dont-ask' }, null)).toEqual({
      mode: 'dont-ask',
      fellBackFrom: null
    })
    expect(botStartingPermission({ agent: 'codex', permissionMode: 'dont-ask' }, null)).toEqual({
      mode: 'ask',
      fellBackFrom: 'dont-ask'
    })
    expect(botStartingPermission({ agent: 'claude' }, 'dont-ask')).toEqual({
      mode: 'dont-ask',
      fellBackFrom: null
    })
    expect(botStartingPermission({ agent: 'codex' }, 'ask')).toEqual({
      mode: 'ask',
      fellBackFrom: null
    })
  })

  it("inherits Don't ask into a bot automation's own Claude agent setup, falling back on another agent", () => {
    const bot = makeTestBot({ agent: 'claude', permissionMode: 'dont-ask' })
    const claudeSetup = botAutomationSetup({ runsIn: 'new', agentSetup: { agent: 'claude' } }, bot)
    expect(claudeSetup).toMatchObject({ agent: 'claude', own: true })
    expect(botStartingPermission(botOnSetup(bot, claudeSetup), null)).toEqual({
      mode: 'dont-ask',
      fellBackFrom: null
    })
    const codexSetup = botAutomationSetup({ runsIn: 'new', agentSetup: { agent: 'codex' } }, bot)
    expect(botStartingPermission(botOnSetup(bot, codexSetup), null)).toEqual({
      mode: 'ask',
      fellBackFrom: 'dont-ask'
    })
  })

  it('says nothing waits for an approval and no approval can be given', () => {
    const permission = { mode: 'dont-ask' as const, fellBackFrom: null }
    expect(botPermissionNotes('claude', permission, 'asker')).toEqual([])
    expect(botPermissionNotes('claude', permission, 'owner')).toEqual([])
    expect(botPermissionNotes('codex', { mode: 'ask', fellBackFrom: 'dont-ask' }, 'asker')).toEqual(
      ['permissionFellBack', 'codexAsk', 'whoeverAskedApproves']
    )
  })

  it('shows a medium-tone allow-list row in the access confirm, never an approval row', () => {
    const permission = { mode: 'dont-ask' as const, fellBackFrom: null }
    expect(botAccessConfirm({ permission, connector: 'slack', google: false })).toEqual({
      tone: 'medium',
      rows: [
        { kind: 'computer' },
        { kind: 'allow-list-only' },
        { kind: 'connector', connector: 'slack' }
      ]
    })
    expect(botAccessConfirm({ permission, connector: 'slack', google: true }).tone).toBe('high')
    expect(botAccessAdvice({ others: 1, permission, google: false })).toEqual({
      open: false,
      fixes: []
    })
    expect(botAccessAdvice({ others: 1, permission, google: true })).toEqual({
      open: true,
      fixes: ['only-me', 'google-off']
    })
  })
})
