import { describe, expect, it } from 'vitest'
import type { BotGroup, BotGroupRemoteMember } from './bot-group-schema'
import {
  botGroupDeletionCandidates,
  botGroupMemberBots,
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

it('keeps guest bots and members of another group out of a group deletion', () => {
  const group = makeGroup({
    members: [
      { botId: 'writer', sessionId: 'w' },
      { botId: 'editor', sessionId: 'e' },
      { botId: 'reviewer', sessionId: 'r' }
    ]
  })
  const bots = [
    { id: 'writer', hostId: 'local' },
    { id: 'writer', hostId: 'runtime:other' },
    { id: 'editor', hostId: 'local' },
    { id: 'reviewer', hostId: 'local' },
    { id: 'bot-r1', hostId: 'runtime:env-a-to-r1' }
  ]
  const other = makeGroup({ id: 'other', members: [{ botId: 'editor', sessionId: 'e2' }] })
  const paired = {
    ...makeGroup({ members: [], remoteMembers: [makeRemoteMember({ botId: 'reviewer' })] }),
    hostId: 'runtime:other'
  }
  expect(botGroupDeletionCandidates(group, bots, [group, other, paired])).toEqual([
    { id: 'writer', hostId: 'local' }
  ])
})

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
})
