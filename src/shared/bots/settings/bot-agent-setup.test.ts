import { describe, expect, it } from 'vitest'
import { applyBotUpdates } from '../../rpc-contract/bots-params'
import { BotSchema } from '../core/bot-record-schemas'
import { makeTestBot } from '../core/bot.test-fixture'
import { botOnSetup } from './bot-agent-setup'

describe('botOnSetup', () => {
  const bot = { agent: 'claude' as const, agentCopy: 'claude.work' }

  it('drops the copy when the setup names another agent', () => {
    expect(botOnSetup(bot, { agent: 'codex' }).agentCopy).toBeUndefined()
  })

  it('keeps the copy when the setup stays on its agent', () => {
    expect(botOnSetup(bot, { agent: 'claude' }).agentCopy).toBe('claude.work')
  })
})

describe('a bot on an agent copy and a bot on a custom agent', () => {
  const onCopy = makeTestBot({ agent: 'claude', agentCopy: 'claude.work' })
  const onCustom = makeTestBot({ agent: 'claude-acp' })

  it('both survive a save, each with its own agent', () => {
    expect(BotSchema.parse(onCopy)).toMatchObject({ agent: 'claude', agentCopy: 'claude.work' })
    expect(BotSchema.parse(onCustom).agent).toBe('claude-acp')
    expect(BotSchema.parse(onCustom).agentCopy).toBeUndefined()
  })

  it('drops the copy when the bot, or one of its chats, moves to a custom agent', () => {
    const moved = applyBotUpdates(onCopy, { agent: 'claude-acp' })
    expect(moved.agent).toBe('claude-acp')
    expect(moved.agentCopy).toBeUndefined()
    expect(botOnSetup(onCopy, { agent: 'claude-acp' }).agentCopy).toBeUndefined()
  })

  it('takes no copy on a custom agent, and takes one once it is back on the built-in', () => {
    expect(applyBotUpdates(onCustom, { agentCopy: 'claude.work' }).agentCopy).toBeUndefined()
    expect(applyBotUpdates(onCustom, { agent: 'claude', agentCopy: 'claude.work' })).toMatchObject({
      agent: 'claude',
      agentCopy: 'claude.work'
    })
  })
})
