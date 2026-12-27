import { describe, expect, it } from 'vitest'
import type { BotGroup, BotGroupRemoteMember } from './bot-group-schema'
import { botGroupMemberBots, resolveRemoteMemberInCatalog } from './bot-group-roster'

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
  it('matches by exact environmentId on the group-owning computer (local)', () => {
    const group = makeGroup({ hostId: 'local' })
    const member = makeRemoteMember({ environmentId: 'env-a-to-r1', botId: 'bot-r1' })
    const bots = [
      { id: 'bot-r1', hostId: 'runtime:env-a-to-r1', chatSessionId: 'chat-r1-home' },
      { id: 'bot-r1', hostId: 'runtime:other-env', chatSessionId: 'chat-r1-home' }
    ]

    expect(resolveRemoteMemberInCatalog(group, member, bots)).toBe(bots[0])
    expect(
      resolveRemoteMemberInCatalog(group, member, [
        { id: 'bot-r1', hostId: 'runtime:other-env', chatSessionId: 'chat-r1-home' }
      ])
    ).toBeUndefined()
  })

  it('resolves a foreign group remote member onto the viewing desktop host by (botId, chatSessionId) without mutating the group', () => {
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
      { id: 'bot-r2', hostId: 'runtime:env-b-to-r2', chatSessionId: 'chat-r2-home' }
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

  it('rejects bots with mismatched chatSessionId or on the group host itself', () => {
    const r1 = makeRemoteMember({ botId: 'bot-r1', chatSessionId: 'chat-r1-home' })
    const group = { ...makeGroup({ remoteMembers: [r1] }), hostId: 'runtime:env-b-to-a' }

    const wrongChat = [
      { id: 'bot-r1', hostId: 'runtime:env-b-to-r1', chatSessionId: 'different-chat' },
      { id: 'bot-r1', hostId: 'runtime:env-b-to-r1', chatSessionId: null }
    ]
    expect(resolveRemoteMemberInCatalog(group, r1, wrongChat)).toBeUndefined()

    const sameHost = [{ id: 'bot-r1', hostId: 'runtime:env-b-to-a', chatSessionId: 'chat-r1-home' }]
    expect(resolveRemoteMemberInCatalog(group, r1, sameHost)).toBeUndefined()
  })

  it('prefers the local host when the viewing desktop itself hosts the remote member', () => {
    const r1 = makeRemoteMember({ botId: 'bot-r1', chatSessionId: 'chat-r1-home' })
    const group = { ...makeGroup({ remoteMembers: [r1] }), hostId: 'runtime:env-b-to-a' }
    const bots = [
      { id: 'bot-r1', hostId: 'runtime:env-b-to-r1-alias', chatSessionId: 'chat-r1-home' },
      { id: 'bot-r1', hostId: 'local', chatSessionId: 'chat-r1-home' }
    ]

    expect(resolveRemoteMemberInCatalog(group, r1, bots)).toBe(bots[1])
  })

  it('falls back to savedRemoteMemberBot when the viewer is not paired with a remote member host', () => {
    const r1 = makeRemoteMember({ botId: 'bot-r1', chatSessionId: 'chat-r1-home', name: 'R1 Bot' })
    const group = { ...makeGroup({ remoteMembers: [r1] }), hostId: 'runtime:env-b-to-a' }
    const bots = [{ id: 'bot-a1', hostId: 'runtime:env-b-to-a', chatSessionId: 'chat-a1' }]

    const resolved = botGroupMemberBots(group, bots)
    expect(resolved).toHaveLength(2)
    expect(resolved[0]).toBe(bots[0])
    expect(resolved[1]).toMatchObject({ id: 'bot-r1', name: 'R1 Bot' })
  })
})
