import { describe, expect, it } from 'vitest'
import type { BotGroupRemoteMember } from '../groups/bot-group-schema'
import { botGroupMemberBots } from '../groups/bot-group-roster'
import { botsWithoutGroupMembers } from './bot-sidebar-entries'

function remoteMember(overrides: Partial<BotGroupRemoteMember> = {}): BotGroupRemoteMember {
  return {
    environmentId: 'paired-a',
    botId: 'remote-member',
    chatSessionId: 'chat-remote-member',
    computer: 'Paired computer',
    joinedAfter: 0,
    name: 'Remote member',
    avatar: null,
    agent: 'claude',
    ...overrides
  }
}

describe('botsWithoutGroupMembers', () => {
  it('keeps standalone bots and hides local and remote group members by host-qualified identity', () => {
    const bots = [
      { id: 'local-member', hostId: 'local' },
      { id: 'remote-member', hostId: 'runtime:paired-a' },
      { id: 'same-id-on-another-host', hostId: 'local' },
      { id: 'same-id-on-another-host', hostId: 'runtime:other-pair' }
    ]
    const groups = [
      {
        hostId: 'local',
        members: [
          { botId: 'local-member', sessionId: 'chat-local-member' },
          { botId: 'same-id-on-another-host', sessionId: 'chat-same-id-local' }
        ],
        remoteMembers: [remoteMember()]
      }
    ]

    expect(botsWithoutGroupMembers(bots, groups)).toEqual([bots[3]])
    expect(botGroupMemberBots(groups[0], bots).map((bot) => bot.id)).toEqual([
      'local-member',
      'same-id-on-another-host',
      'remote-member'
    ])
  })
})
