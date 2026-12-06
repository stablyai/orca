import { describe, expect, it } from 'vitest'
import { discordResultsAvailability, discordResultsChannelOf } from './bot-discord-results-place'

describe('discordResultsChannelOf', () => {
  it.each([
    'discord:111:222',
    'https://discord.com/channels/111/222',
    'https://ptb.discord.com/channels/111/222/',
    ' https://discordapp.com/channels/111/222?x=1 '
  ])('reads %s', (value) => {
    expect(discordResultsChannelOf(value)).toEqual({ guildId: '111', channelId: '222' })
  })

  it.each([
    '#reports',
    'https://discord.com/channels/111/222/333',
    'https://discord.com/channels/@me/222',
    'https://evil.example/discord.com/channels/111/222',
    'discord:111:222:333'
  ])('refuses %s', (value) => {
    expect(discordResultsChannelOf(value)).toBeNull()
  })
})

describe('discordResultsAvailability', () => {
  const channel = { guildId: '111', channelId: '222' }
  const guild = { guildId: '111', guildName: 'Team' }

  it('allows any channel of a server without channel limits', () => {
    expect(
      discordResultsAvailability({ discord: { applicationId: '9', guilds: [guild] } }, channel)
    ).toBe('available')
  })

  it('follows the bot’s Discord bot, servers and channel limits', () => {
    expect(discordResultsAvailability({}, channel)).toBe('no_discord')
    expect(
      discordResultsAvailability({ discord: { applicationId: '9', guilds: [] } }, channel)
    ).toBe('left_server')
    expect(
      discordResultsAvailability(
        {
          discord: {
            applicationId: '9',
            guilds: [{ ...guild, channels: [{ id: '7', name: 'ops' }] }]
          }
        },
        channel
      )
    ).toBe('channel_not_allowed')
  })
})
