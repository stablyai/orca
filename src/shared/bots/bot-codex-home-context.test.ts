import { expect, it } from 'vitest'
import { makeTestBot } from '../../main/bots/core/bot.test-fixture'
import { partitionPersistedBots } from '../bot-types'
import { applyBotUpdates, BotUpdate } from '../rpc-contract/bots-params'

it('round trips a Home limit, rejects an invalid threshold and removes the entire override', () => {
  const bot = makeTestBot({ agent: 'codex', launch: { model: 'example' } })
  const context = { model: 'example', window: 526316, compact: 440000 }
  const edit = (codexHomeContext: unknown) =>
    BotUpdate.safeParse({ botId: bot.id, updates: { codexHomeContext } })
  const saved = edit(context)
  expect(saved.success).toBe(true)
  if (!saved.success) {
    throw saved.error
  }
  const stored = JSON.parse(JSON.stringify([applyBotUpdates(bot, saved.data.updates)]))
  const [loaded] = partitionPersistedBots(stored, []).bots
  expect(loaded.codexHomeContext).toEqual(context)
  expect(edit({ ...context, compact: 600000 }).success).toBe(false)
  expect(applyBotUpdates(loaded, { codexHomeContext: null })).not.toHaveProperty('codexHomeContext')
})
