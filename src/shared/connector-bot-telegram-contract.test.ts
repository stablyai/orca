import { describe, expect, it } from 'vitest'
import { BotSchema, botTelegramBots, type Bot } from './bot-types'
import { applyBotUpdates } from './rpc-contract/bots-params'

function makeLegacyBotRecord(): Record<string, unknown> {
  return {
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-scout',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: {
      needsPermission: true,
      taskComplete: true,
      couldNotFinish: true
    },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  }
}

describe('Telegram connector contract & BotSchema compatibility', () => {
  it('parses legacy bots without telegramBots and recovers from malformed telegramBots', () => {
    const legacy = BotSchema.parse(makeLegacyBotRecord())
    expect(legacy.telegramBots).toBeUndefined()
    expect(botTelegramBots(legacy)).toEqual([])

    const malformed = BotSchema.parse({
      ...makeLegacyBotRecord(),
      telegramBots: [{ telegramBotId: 'not-numeric', botUsername: '' }]
    })
    expect(malformed.telegramBots).toBeUndefined()

    const withTelegram = BotSchema.parse({
      ...makeLegacyBotRecord(),
      telegramBots: [
        {
          telegramBotId: '100001001',
          botUsername: 'scout_a8f29c_bot',
          botName: 'Scout',
          ownerTelegramUserId: '500001',
          ownerName: 'Maya Lin',
          ownerUsername: 'mayalin'
        }
      ],
      // Legacy bots.json records with the removed telegramMirror flag still parse cleanly.
      telegramMirror: true
    })
    expect(botTelegramBots(withTelegram)).toHaveLength(1)
    expect('telegramMirror' in withTelegram).toBe(false)
  })

  it('drops Telegram member entries when a Telegram bot is removed via applyBotUpdates', () => {
    const bot: Bot = BotSchema.parse({
      ...makeLegacyBotRecord(),
      telegramBots: [
        { telegramBotId: '100001001', botUsername: 'scout_a8f29c_bot' },
        { telegramBotId: '100002002', botUsername: 'pip_b9e12d_bot' }
      ],
      members: [
        { id: '600001', name: 'Daniel Cho', source: 'telegram', workspaceId: '100001001' },
        { id: '600002', name: 'Priya Nair', source: 'telegram', workspaceId: '100002002' },
        { id: 'U001', name: 'Maya Lin', source: 'slack', workspaceId: 'T001' }
      ]
    })

    const next = applyBotUpdates(bot, {
      telegramBots: [{ telegramBotId: '100002002', botUsername: 'pip_b9e12d_bot' }]
    })
    expect(next.members.map((m) => m.id)).toEqual(['600002', 'U001'])
  })
})
