// A Discord server's limits are saved as entries added or taken off one server's list, applied to the
// lists the host has then, so saves made from the same Settings snapshot keep each other's change.
import { describe, expect, it } from 'vitest'
import { BotSchema, type Bot } from '../bot-types'
import { applyBotUpdates, BotUpdate, type BotHostUpdates } from '../rpc-contract/bots-params'
import { BOT_MAX_DISCORD_LIMITS, DISCORD_LIMITS_FULL } from './bot-discord-guild'

const engineers = { id: 'role-eng', name: 'Engineers' }
const design = { id: 'role-design', name: 'Design' }
const support = { id: 'chan-support', name: 'support' }

const stored: Bot = BotSchema.parse({
  id: 'bot-1',
  name: 'Ivy',
  hostId: 'local',
  folder: 'ivy',
  folderWorkspaceId: 'ws-ivy',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: {
    needsPermission: false,
    taskComplete: false,
    couldNotFinish: false
  },
  members: [
    { id: 'u-a', name: 'Sam', source: 'discord', workspaceId: 'guild-a' },
    { id: 'u-b', name: 'Bea', source: 'discord', workspaceId: 'guild-b' }
  ],
  slack: null,
  linear: null,
  github: null,
  discord: {
    applicationId: 'app-1',
    guilds: [
      { guildId: 'guild-a', guildName: 'A', roles: [engineers, design] },
      { guildId: 'guild-b', guildName: 'B' }
    ]
  },
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
})

/** An update as a client sends it, through the RPC's own schema. */
const sent = (discordGuildLimits: unknown): BotHostUpdates =>
  BotUpdate.parse({ botId: stored.id, updates: { discordGuildLimits } }).updates

const guild = (bot: Bot, guildId: string) =>
  bot.discord?.guilds.find((entry) => entry.guildId === guildId)

describe('a Discord server’s limits in bots.update', () => {
  it('keeps another server’s save made from the same snapshot', () => {
    const forA = sent({ guildId: 'guild-a', roles: { remove: [design.id] } })
    const forB = sent({ guildId: 'guild-b', channels: { add: [support] } })

    // Both cards rendered from `stored`; B's save reaches the host after A's.
    const afterBoth = applyBotUpdates(applyBotUpdates(stored, forA), forB)

    expect(afterBoth.discord).toEqual({
      applicationId: 'app-1',
      guilds: [
        { guildId: 'guild-a', guildName: 'A', roles: [engineers] },
        { guildId: 'guild-b', guildName: 'B', channels: [support] }
      ]
    })
    expect(afterBoth.members.map((member) => member.id)).toEqual(['u-a', 'u-b'])
  })

  it('keeps both removals when two views of the same list each take one entry off', () => {
    const offEngineers = sent({
      guildId: 'guild-a',
      roles: { remove: [engineers.id] }
    })
    const offDesign = sent({
      guildId: 'guild-a',
      roles: { remove: [design.id] }
    })

    const afterBoth = applyBotUpdates(applyBotUpdates(stored, offEngineers), offDesign)

    expect(guild(afterBoth, 'guild-a')?.roles).toEqual([])
  })

  it('keeps a removal when another view of the same list adds an entry', () => {
    const offDesign = sent({
      guildId: 'guild-a',
      roles: { remove: [design.id] }
    })
    const addOps = sent({
      guildId: 'guild-a',
      roles: { add: [{ id: 'role-ops', name: 'Ops' }] }
    })

    const afterBoth = applyBotUpdates(applyBotUpdates(stored, offDesign), addOps)

    expect(guild(afterBoth, 'guild-a')?.roles).toEqual([engineers, { id: 'role-ops', name: 'Ops' }])
  })

  it('changes only the list it names, adds an entry once, and nothing for a server no longer listed', () => {
    const withChannel = applyBotUpdates(
      stored,
      sent({ guildId: 'guild-a', channels: { add: [support] } })
    )
    const again = applyBotUpdates(
      withChannel,
      sent({ guildId: 'guild-a', channels: { add: [support] } })
    )
    expect(guild(again, 'guild-a')).toEqual({
      guildId: 'guild-a',
      guildName: 'A',
      roles: [engineers, design],
      channels: [support]
    })

    const gone = applyBotUpdates(
      stored,
      sent({ guildId: 'guild-left', roles: { add: [engineers] } })
    )
    expect(gone.discord).toEqual(stored.discord)
    expect(gone.members).toEqual(stored.members)
  })

  it('refuses an add past the limit, so the record still loads', () => {
    const full = Array.from({ length: BOT_MAX_DISCORD_LIMITS - 2 }, (_, index) => ({
      id: `role-${index}`,
      name: `Role ${index}`
    }))
    const atLimit = applyBotUpdates(stored, sent({ guildId: 'guild-a', roles: { add: full } }))
    expect(guild(atLimit, 'guild-a')?.roles).toHaveLength(BOT_MAX_DISCORD_LIMITS)
    expect(() =>
      applyBotUpdates(
        atLimit,
        sent({
          guildId: 'guild-a',
          roles: { add: [{ id: 'one-more', name: 'x' }] }
        })
      )
    ).toThrow(DISCORD_LIMITS_FULL)
  })

  it('takes no whole Discord record, and no whole list, from a client', () => {
    const replaced = BotUpdate.safeParse({
      botId: stored.id,
      updates: { discord: { applicationId: 'app-1', guilds: [] } }
    })
    expect(replaced.success).toBe(false)
    const wholeList = BotUpdate.safeParse({
      botId: stored.id,
      updates: {
        discordGuildLimits: { guildId: 'guild-a', roles: [engineers] }
      }
    })
    expect(wholeList.success).toBe(false)
  })
})
