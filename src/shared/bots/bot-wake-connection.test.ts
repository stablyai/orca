import { describe, expect, it } from 'vitest'
import {
  BOT_WAKE_CONNECTION_FIELDS,
  BotSchema,
  botHasWakeConnection,
  type Bot,
  type BotWakeConnectionField
} from '../bot-types'
import { makeTestBot } from './bot.test-fixture'

// Classify every field on `Bot` so adding a new connector field fails both typecheck and this test
// until `BOT_WAKE_CONNECTION_FIELDS` and `botHasWakeConnection` decide whether it can wake a bot.
const BOT_FIELD_WAKE_CLASSIFICATION: Record<keyof Bot, 'wake' | 'other'> = {
  id: 'other',
  name: 'other',
  hostId: 'other',
  folder: 'other',
  folderWorkspaceId: 'other',
  agent: 'other',
  avatar: 'other',
  avatarColor: 'other',
  avatarOutfit: 'other',
  generatedOverMascot: 'other',
  avatarRevision: 'other',
  avatarRevisionEpoch: 'other',
  paused: 'other',
  permissionMode: 'other',
  homePermissionFollowed: 'other',
  launch: 'other',
  notifications: 'other',
  members: 'other',
  shares: 'other',
  slack: 'wake',
  slackApps: 'wake',
  slackPending: 'other',
  linear: 'wake',
  linearWorkspaces: 'wake',
  github: 'wake',
  discordServers: 'wake',
  telegramBots: 'wake',
  larkApps: 'wake',
  slackMirror: 'other',
  google: 'other',
  googleAccounts: 'other',
  hostMcpServers: 'other',
  skillProjects: 'other',
  projectId: 'other',
  projectSecretGrants: 'other',
  sidebarOrder: 'other',
  chatSessionId: 'other',
  chatStartedAt: 'other',
  chatAgent: 'other',
  lookAround: 'other',
  tidyUp: 'other',
  itemsStale: 'other',
  itemsSeen: 'other',
  itemsCleared: 'other',
  itemsSeenBy: 'other',
  itemsClearedBy: 'other',
  itemActivityMarksBy: 'other',
  shareViewer: 'other',
  itemActivityMarks: 'other',
  firstRun: 'other',
  codeWorkTip: 'other',
  remoteOfferKickoff: 'other',
  acceptedOffers: 'other',
  offerAnswers: 'other',
  workspaceChatPlacements: 'other',
  handedPairedWorkspaces: 'other',
  cancelledWaits: 'other',
  importedFrom: 'other',
  sharedFrom: 'other',
  templateId: 'other',
  createdAt: 'other',
  updatedAt: 'other'
}

const SINGLE_WAKE_CONNECTION_FIXTURES: Record<BotWakeConnectionField, Partial<Bot>> = {
  slack: { slack: { teamId: 'T1', appId: 'A1' } },
  slackApps: { slack: null, slackApps: [{ teamId: 'T1', appId: 'A1' }] },
  linear: { linear: { workspaceId: 'W1', workspaceName: 'Acme' } },
  linearWorkspaces: {
    linear: null,
    linearWorkspaces: [{ workspaceId: 'W1', workspaceName: 'Acme' }]
  },
  github: { github: {} },
  discordServers: { discordServers: [{ guildId: '123456789012345678', guildName: 'Acme' }] },
  telegramBots: { telegramBots: [{ telegramBotId: '123456789', botUsername: 'acme_bot' }] },
  larkApps: { larkApps: [{ appId: 'cli_a1b2c3', region: 'lark' }] }
}

describe('botHasWakeConnection', () => {
  it('lists every wake-connection field on BotSchema without missing newly added fields', () => {
    const schemaFields = Object.keys(BotSchema.shape).sort()
    const classifiedFields = Object.keys(BOT_FIELD_WAKE_CLASSIFICATION).sort()
    expect(schemaFields).toEqual(classifiedFields)

    const classifiedWakeFields = Object.entries(BOT_FIELD_WAKE_CLASSIFICATION)
      .filter(([, kind]) => kind === 'wake')
      .map(([field]) => field)
      .sort()
    expect([...BOT_WAKE_CONNECTION_FIELDS].sort()).toEqual(classifiedWakeFields)
  })

  it('returns true when any single wake-connection field is set, legacy or multi-workspace', () => {
    for (const field of BOT_WAKE_CONNECTION_FIELDS) {
      const bot = BotSchema.parse({
        ...makeTestBot(),
        ...SINGLE_WAKE_CONNECTION_FIXTURES[field]
      })
      expect(botHasWakeConnection(bot), `expected ${field} to count as a wake connection`).toBe(
        true
      )
    }
  })

  it('returns false when no wake-connection field is set, including Google-only bots', () => {
    const bare = BotSchema.parse(makeTestBot())
    expect(botHasWakeConnection(bare)).toBe(false)

    const googleOnly = BotSchema.parse({
      ...makeTestBot(),
      slack: null,
      slackApps: [],
      linear: null,
      linearWorkspaces: [],
      github: null,
      discordServers: [],
      telegramBots: [],
      larkApps: [],
      google: true,
      googleAccounts: ['owner@example.com'],
      hostMcpServers: true
    })
    expect(botHasWakeConnection(googleOnly)).toBe(false)
  })
})
