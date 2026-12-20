import { describe, expect, it } from 'vitest'
import type { ExternalConversationLink } from '../connectors/external-conversation-link'
import type { BotRequestAsker } from './bot-acts-for'
import {
  botMemoryChatScopeAllowsProvider,
  classifyBotMemoryChatScope,
  isVerifiedBotMemoryChatIdentity,
  providerSupportsSharedChannelIsolation,
  unknownBotMemoryChatScope,
  type BotMemoryChatScope,
  type BotMemoryChatScopeBot,
  type BotMemoryChatScopeEvidence
} from './bot-memory-chat-scope'
import type { BotHomeOf } from './bot-home-of'

const OWNER_ASKER: BotRequestAsker = { kind: 'owner' }
const OWNER: BotMemoryChatScope = {
  chatVisibility: 'private-home',
  isSharedChannel: false,
  requesterId: 'owner',
  isOwnerRequester: true,
  personalMemoryAllowed: true
}
const UNKNOWN: BotMemoryChatScope = unknownBotMemoryChatScope()

function botOf(overrides: Partial<BotMemoryChatScopeBot> = {}): BotMemoryChatScopeBot {
  return { chatSessionId: 'home', members: [], shares: [], ...overrides }
}

function slackThreadLink(sessionId = 'shared'): ExternalConversationLink {
  return {
    source: 'slack',
    externalId: 'T1:C1:123.456:UBOT',
    sessionId,
    agent: 'claude',
    paneKey: `pane-${sessionId}`,
    createdAt: 1
  }
}

function slackDmLink(sessionId = 'dm'): ExternalConversationLink {
  return {
    source: 'slack',
    externalId: 'T1:D1:D1:UBOT',
    sessionId,
    agent: 'claude',
    paneKey: `pane-${sessionId}`,
    createdAt: 1
  }
}

function owner(ownerHome = 'home'): BotMemoryChatScopeEvidence {
  return {
    bot: botOf({ chatSessionId: ownerHome }),
    sessionId: ownerHome,
    homeOf: 'owner',
    links: [],
    askers: [OWNER_ASKER]
  }
}

function shared(
  askers: readonly BotRequestAsker[],
  overrides: Partial<BotMemoryChatScopeEvidence> = {}
): BotMemoryChatScopeEvidence {
  return {
    bot: botOf(),
    sessionId: 'shared',
    homeOf: null,
    links: [slackThreadLink('shared')],
    askers,
    ...overrides
  }
}

function slackMember(
  userId = 'U2',
  overrides: Partial<Extract<BotRequestAsker, { kind: 'person' }>> = {}
): BotRequestAsker {
  return {
    kind: 'person',
    source: 'slack',
    userId,
    name: 'Sam',
    workspaceId: 'T1',
    role: 'member',
    ...overrides
  }
}

function orcaMember(
  userId = 'acct-1',
  overrides: Partial<Extract<BotRequestAsker, { kind: 'person' }>> = {}
): BotRequestAsker {
  return {
    kind: 'person',
    source: 'orca',
    userId,
    workspaceId: null,
    role: 'member',
    ...overrides
  }
}

describe('classifyBotMemoryChatScope', () => {
  it('keeps the owner unshared private Home Chat as private-home', () => {
    expect(classifyBotMemoryChatScope(owner())).toEqual(OWNER)
    expect(classifyBotMemoryChatScope({ ...owner(), askers: [] })).toEqual(OWNER)
  })

  it('fails closed to unknown when evidence is missing or cannot be verified', () => {
    const base = owner()
    for (const evidence of [
      { ...base, bot: null },
      { ...base, links: null },
      { ...base, askers: null },
      { ...base, askers: [{ kind: 'unknown' } satisfies BotRequestAsker] },
      { ...base, bot: botOf({ members: [{ id: 'm1', name: 'Mina' }] }) },
      { ...base, sessionId: 'other' },
      { ...base, links: [slackThreadLink('a'), slackThreadLink('b')] },
      {
        ...base,
        links: [
          {
            source: 'github',
            externalId: 'owner/repo#1',
            sessionId: 'home',
            agent: 'claude',
            paneKey: 'pane',
            createdAt: 1
          }
        ]
      },
      { ...base, links: [{ ...slackThreadLink('home'), sessionId: 'elsewhere' }] },
      { ...base, links: [{ ...slackThreadLink('home'), externalId: 'opaque' }] }
    ] satisfies BotMemoryChatScopeEvidence[]) {
      expect(classifyBotMemoryChatScope(evidence)).toEqual(UNKNOWN)
    }
  })

  it('classifies a verified Slack channel thread as shared-channel', () => {
    expect(classifyBotMemoryChatScope(shared([slackMember()]))).toEqual({
      chatVisibility: 'shared-channel',
      isSharedChannel: true,
      externalWorkspaceId: 'T1',
      externalChannelId: 'C1',
      requesterId: 'U2',
      isOwnerRequester: false,
      personalMemoryAllowed: false
    })
    expect(classifyBotMemoryChatScope(shared([OWNER_ASKER]))).toEqual({
      chatVisibility: 'shared-channel',
      isSharedChannel: true,
      externalWorkspaceId: 'T1',
      externalChannelId: 'C1',
      requesterId: 'owner',
      isOwnerRequester: true,
      personalMemoryAllowed: false
    })
  })

  it('rejects conflicting or unverified shared-channel requesters', () => {
    for (const askers of [
      [],
      [OWNER_ASKER, slackMember()],
      [slackMember('U2'), slackMember('U3')],
      [slackMember('U2', { workspaceId: 'T2' })],
      [slackMember('U2', { role: null })],
      [slackMember('U2', { source: 'orca' })]
    ] satisfies BotRequestAsker[][]) {
      expect(classifyBotMemoryChatScope(shared(askers))).toEqual(UNKNOWN)
    }
  })

  it('resolves the current speaker in a Slack channel thread regardless of the opener role', () => {
    const memberOpener = { role: 'member' as const }
    const ownerOpener = { role: 'owner' as const }
    const linkWith = (opener: { role: 'owner' | 'member' }) => ({
      links: [{ ...slackThreadLink('shared'), opener }]
    })
    expect(classifyBotMemoryChatScope(shared([OWNER_ASKER], linkWith(memberOpener)))).toEqual({
      chatVisibility: 'shared-channel',
      isSharedChannel: true,
      externalWorkspaceId: 'T1',
      externalChannelId: 'C1',
      requesterId: 'owner',
      isOwnerRequester: true,
      personalMemoryAllowed: false
    })
    expect(classifyBotMemoryChatScope(shared([slackMember('U3')], linkWith(memberOpener)))).toEqual(
      {
        chatVisibility: 'shared-channel',
        isSharedChannel: true,
        externalWorkspaceId: 'T1',
        externalChannelId: 'C1',
        requesterId: 'U3',
        isOwnerRequester: false,
        personalMemoryAllowed: false
      }
    )
    expect(classifyBotMemoryChatScope(shared([slackMember('U2')], linkWith(ownerOpener)))).toEqual({
      chatVisibility: 'shared-channel',
      isSharedChannel: true,
      externalWorkspaceId: 'T1',
      externalChannelId: 'C1',
      requesterId: 'U2',
      isOwnerRequester: false,
      personalMemoryAllowed: false
    })
  })

  it('fails closed when the link opener conflicts with the current requester in a DM', () => {
    for (const evidence of [
      shared([slackMember()], {
        sessionId: 'dm',
        links: [{ ...slackDmLink('dm'), opener: { role: 'owner', dm: true as const } }]
      }),
      {
        bot: botOf({ chatSessionId: 'dm' }),
        sessionId: 'dm',
        homeOf: 'owner' as const,
        links: [{ ...slackDmLink('dm'), opener: { role: 'member' as const, dm: true as const } }],
        askers: [OWNER_ASKER]
      },
      shared([slackMember()], {
        links: [
          { ...slackThreadLink('shared'), opener: { role: 'member' as const, dm: true as const } }
        ]
      })
    ] satisfies BotMemoryChatScopeEvidence[]) {
      expect(classifyBotMemoryChatScope(evidence)).toEqual(UNKNOWN)
    }
  })

  it('fails closed when the verified requester place disagrees with the linked Slack place', () => {
    expect(classifyBotMemoryChatScope(shared([slackMember()], { requesterPlaceId: 'C2' }))).toEqual(
      UNKNOWN
    )
    expect(classifyBotMemoryChatScope(shared([slackMember()], { requesterPlaceId: 'C1' }))).toEqual(
      {
        chatVisibility: 'shared-channel',
        isSharedChannel: true,
        externalWorkspaceId: 'T1',
        externalChannelId: 'C1',
        requesterId: 'U2',
        isOwnerRequester: false,
        personalMemoryAllowed: false
      }
    )
    expect(
      classifyBotMemoryChatScope(
        shared([slackMember()], {
          sessionId: 'dm',
          links: [slackDmLink('dm')],
          requesterPlaceId: 'D2'
        })
      )
    ).toEqual(UNKNOWN)
  })

  it('classifies a verified Slack DM non-owner requester as non-owner', () => {
    const evidence = shared([slackMember('U2')], {
      sessionId: 'dm',
      links: [slackDmLink('dm')]
    })
    expect(classifyBotMemoryChatScope(evidence)).toEqual({
      chatVisibility: 'non-owner',
      isSharedChannel: false,
      externalWorkspaceId: 'T1',
      externalChannelId: 'D1',
      requesterId: 'U2',
      isOwnerRequester: false,
      personalMemoryAllowed: false
    })
  })

  it('keeps an owner unshared Slack DM private-home and rejects a shared owner DM', () => {
    const dm = slackDmLink('dm')
    expect(
      classifyBotMemoryChatScope({
        bot: botOf({ chatSessionId: 'dm' }),
        sessionId: 'dm',
        homeOf: 'owner',
        links: [dm],
        askers: [OWNER_ASKER]
      })
    ).toEqual({
      ...OWNER,
      externalWorkspaceId: 'T1',
      externalChannelId: 'D1'
    })
    expect(
      classifyBotMemoryChatScope({
        bot: botOf({
          chatSessionId: 'dm',
          shares: [{ kind: 'invite', shareId: 's1', email: 'a@b.c', addedAt: 1 }]
        }),
        sessionId: 'dm',
        homeOf: 'owner',
        links: [dm],
        askers: [OWNER_ASKER]
      })
    ).toEqual(UNKNOWN)
  })

  it('classifies a verified teammate Home Chat as non-owner', () => {
    const homeOf: BotHomeOf = { accountId: 'acct-1' }
    const evidence: BotMemoryChatScopeEvidence = {
      bot: botOf(),
      sessionId: 'teammate',
      homeOf,
      links: [],
      askers: [orcaMember('acct-1')]
    }
    expect(classifyBotMemoryChatScope(evidence)).toEqual({
      chatVisibility: 'non-owner',
      isSharedChannel: false,
      requesterId: 'acct-1',
      isOwnerRequester: false,
      personalMemoryAllowed: false
    })
    for (const askers of [
      [],
      [orcaMember('acct-2')],
      [OWNER_ASKER],
      [orcaMember('acct-1'), orcaMember('acct-2')],
      [orcaMember('acct-1', { workspaceId: 'T1' })]
    ] satisfies BotRequestAsker[][]) {
      expect(classifyBotMemoryChatScope({ ...evidence, askers })).toEqual(UNKNOWN)
    }
  })
})

describe('shared-channel isolation capabilities', () => {
  const sharedScope = classifyBotMemoryChatScope(shared([slackMember()]))
  const nonOwnerScope = classifyBotMemoryChatScope(
    shared([slackMember()], { sessionId: 'dm', links: [slackDmLink('dm')] })
  )

  it('requires explicit opt-in on the provider capabilities', () => {
    expect(providerSupportsSharedChannelIsolation({ sharedChannelIsolation: true })).toBe(true)
    expect(providerSupportsSharedChannelIsolation({ sharedChannelIsolation: false })).toBe(false)
    expect(providerSupportsSharedChannelIsolation({})).toBe(false)
    expect(providerSupportsSharedChannelIsolation(null)).toBe(false)
  })

  it('only allows verified private-home or opt-in isolated chats', () => {
    expect(isVerifiedBotMemoryChatIdentity(OWNER)).toBe(true)
    expect(isVerifiedBotMemoryChatIdentity(sharedScope)).toBe(true)
    expect(isVerifiedBotMemoryChatIdentity(nonOwnerScope)).toBe(true)
    expect(isVerifiedBotMemoryChatIdentity(UNKNOWN)).toBe(false)
    expect(isVerifiedBotMemoryChatIdentity({ ...OWNER, personalMemoryAllowed: false })).toBe(false)
    expect(isVerifiedBotMemoryChatIdentity({ ...sharedScope, externalChannelId: undefined })).toBe(
      false
    )
    expect(isVerifiedBotMemoryChatIdentity({ ...nonOwnerScope, personalMemoryAllowed: true })).toBe(
      false
    )

    expect(botMemoryChatScopeAllowsProvider(OWNER, false)).toBe(true)
    expect(botMemoryChatScopeAllowsProvider(UNKNOWN, true)).toBe(false)
    expect(botMemoryChatScopeAllowsProvider(sharedScope, false)).toBe(false)
    expect(botMemoryChatScopeAllowsProvider(nonOwnerScope, false)).toBe(false)
    expect(botMemoryChatScopeAllowsProvider(sharedScope, true)).toBe(true)
    expect(botMemoryChatScopeAllowsProvider(nonOwnerScope, true)).toBe(true)
    expect(
      botMemoryChatScopeAllowsProvider({ ...sharedScope, personalMemoryAllowed: true }, true)
    ).toBe(false)
  })
})
