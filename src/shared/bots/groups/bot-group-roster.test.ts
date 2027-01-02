import { describe, expect, it } from 'vitest'
import type { BotGroup, BotGroupRemoteMember } from './bot-group-schema'
import {
  botGroupMemberBotEntries,
  botGroupMemberBots,
  botGroupRosterWithoutMember,
  resolveRemoteMemberInCatalog
} from './bot-group-roster'

function makeRemoteMember(overrides: Partial<BotGroupRemoteMember> = {}): BotGroupRemoteMember {
  return {
    environmentId: 'env-a-to-r1',
    botId: 'bot-r1',
    chatSessionId: 'chat-r1-home',
    computer: 'Linux R1',
    joinedAfter: 0,
    name: 'Worker R1',
    avatar: null,
    agent: 'claude',
    ...overrides
  }
}

function makeGroup(overrides: Partial<BotGroup> = {}): BotGroup {
  return {
    id: 'group-1',
    name: 'Mixed Fleet',
    hostId: 'local',
    revision: 1,
    folder: 'mixed-fleet',
    folderWorkspaceId: 'ws-group-1',
    createdAt: 1,
    members: [{ botId: 'bot-a1', sessionId: 'sess-a1' }],
    remoteMembers: [makeRemoteMember()],
    replyMode: { kind: 'all' },
    ...overrides
  }
}

describe('resolveRemoteMemberInCatalog', () => {
  it('finds remote members under this viewer pairings, also after their Home Chat was replaced', () => {
    const r1 = makeRemoteMember({
      environmentId: 'env-a-to-r1',
      botId: 'bot-r1',
      chatSessionId: 'chat-r1-home',
      name: 'R1 Bot'
    })
    const r2 = makeRemoteMember({
      environmentId: 'env-a-to-r2',
      botId: 'bot-r2',
      chatSessionId: 'chat-r2-home',
      name: 'R2 Bot'
    })
    const group = {
      ...makeGroup({ remoteMembers: [r1, r2] }),
      hostId: 'runtime:env-b-to-a'
    }
    const viewerBots = [
      { id: 'bot-a1', hostId: 'runtime:env-b-to-a', chatSessionId: 'chat-a1' },
      { id: 'bot-r1', hostId: 'runtime:env-b-to-r1', chatSessionId: 'chat-r1-home' },
      { id: 'bot-r2', hostId: 'runtime:env-b-to-r2', chatSessionId: 'chat-r2-new-home' }
    ]

    expect(resolveRemoteMemberInCatalog(group, r1, viewerBots)).toBe(viewerBots[1])
    expect(resolveRemoteMemberInCatalog(group, r2, viewerBots)).toBe(viewerBots[2])
    expect(botGroupMemberBots(group, viewerBots)).toEqual([
      viewerBots[0],
      viewerBots[1],
      viewerBots[2]
    ])
    // Stored remoteMembers keep the owning computer's environment IDs untouched.
    expect(group.remoteMembers?.map((m) => m.environmentId)).toEqual(['env-a-to-r1', 'env-a-to-r2'])
  })

  it('removes a host-qualified remote member while retaining same-id bots on other hosts', () => {
    const group = makeGroup({
      members: [{ botId: 'bot-r1', sessionId: 'local-session' }],
      remoteMembers: [makeRemoteMember({ botId: 'bot-r1' })]
    })

    expect(
      botGroupRosterWithoutMember(group, { hostId: 'runtime:env-a-to-r1', id: 'bot-r1' })
    ).toEqual({
      botIds: ['bot-r1'],
      remoteBots: []
    })
    expect(botGroupRosterWithoutMember(group, { hostId: 'local', id: 'bot-r1' })).toEqual({
      botIds: [],
      remoteBots: [
        {
          environmentId: 'env-a-to-r1',
          botId: 'bot-r1',
          chatSessionId: 'chat-r1-home',
          name: 'Worker R1',
          avatar: null,
          agent: 'claude'
        }
      ]
    })
  })

  it('keeps a saved remote identity when the displayed catalog bot resolves on another host', () => {
    const group = {
      ...makeGroup(),
      hostId: 'runtime:host-b',
      members: [{ botId: 'local-member', sessionId: 'local-session' }],
      remoteMembers: [
        makeRemoteMember({ environmentId: 'host-a', botId: 'local-member', name: 'Remote member' })
      ]
    }
    const entries = botGroupMemberBotEntries(group, [
      { id: 'local-member', hostId: 'runtime:host-b', name: 'Host B member' },
      { id: 'local-member', hostId: 'local', name: 'Host A member' }
    ])

    expect(entries.map(({ ref }) => ref)).toEqual([
      { hostId: 'runtime:host-b', id: 'local-member' },
      { hostId: 'runtime:host-a', id: 'local-member' }
    ])
    expect(entries[1]?.bot.name).toBe('Host A member')
  })
})
