// A Discord server's limits are saved one server at a time, merged into the servers the host has
// then, so two servers' saves made from the same Settings snapshot keep each other's change.
import { describe, expect, it } from 'vitest'
import { BotSchema, type Bot } from '../bot-types'
import { applyBotUpdates, BotUpdate } from '../rpc-contract/bots-params'

const engineers = { id: 'role-eng', name: 'Engineers' }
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
  notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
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
      { guildId: 'guild-a', guildName: 'A' },
      { guildId: 'guild-b', guildName: 'B' }
    ]
  },
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
})

describe('a Discord server’s limits in bots.update', () => {
  it('keeps another server’s save made from the same snapshot', () => {
    const forA = BotUpdate.parse({
      botId: stored.id,
      updates: { discordGuildLimits: { guildId: 'guild-a', roles: [engineers] } }
    }).updates
    const forB = BotUpdate.parse({
      botId: stored.id,
      updates: { discordGuildLimits: { guildId: 'guild-b', channels: [support] } }
    }).updates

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

  it('changes only the list it names, and nothing for a server no longer listed', () => {
    const withRoles = applyBotUpdates(stored, {
      discordGuildLimits: { guildId: 'guild-a', roles: [engineers] }
    })
    const withChannels = applyBotUpdates(withRoles, {
      discordGuildLimits: { guildId: 'guild-a', channels: [support] }
    })
    expect(withChannels.discord?.guilds[0]).toEqual({
      guildId: 'guild-a',
      guildName: 'A',
      roles: [engineers],
      channels: [support]
    })

    const gone = applyBotUpdates(stored, {
      discordGuildLimits: { guildId: 'guild-left', roles: [engineers] }
    })
    expect(gone.discord).toEqual(stored.discord)
    expect(gone.members).toEqual(stored.members)
  })

  it('takes no whole Discord record from a client', () => {
    const replaced = BotUpdate.safeParse({
      botId: stored.id,
      updates: { discord: { applicationId: 'app-1', guilds: [] } }
    })
    expect(replaced.success).toBe(false)
  })
})
