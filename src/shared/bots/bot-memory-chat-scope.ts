import type { Bot } from '../bot-types'
import { isSlackChannelThread, slackPlaceOfConversation } from '../connectors/slack-place'
import type {
  ConnectorSource,
  ExternalConversationLink
} from '../connectors/external-conversation-link'
import type { BotRequestAsker, BotRequestPerson } from './bot-acts-for'
import type { BotHomeOf } from './bot-home-of'

export const BOT_MEMORY_CHAT_VISIBILITIES = [
  'private-home',
  'shared-channel',
  'non-owner',
  'unknown'
] as const
export type BotMemoryChatVisibility = (typeof BOT_MEMORY_CHAT_VISIBILITIES)[number]

export type BotMemoryChatScope = {
  chatVisibility: BotMemoryChatVisibility
  isSharedChannel: boolean
  externalWorkspaceId?: string
  externalChannelId?: string
  requesterId?: string
  isOwnerRequester: boolean
  personalMemoryAllowed: boolean
}

export type BotMemoryChatScopeBot = Pick<Bot, 'chatSessionId' | 'shares' | 'members'>

export type BotMemoryChatScopeEvidence = {
  bot: BotMemoryChatScopeBot | null
  sessionId: string
  homeOf: BotHomeOf | null
  links: readonly ExternalConversationLink[] | null
  askers: readonly BotRequestAsker[] | null
  requesterPlaceId?: string
}

export function unknownBotMemoryChatScope(): BotMemoryChatScope {
  return {
    chatVisibility: 'unknown',
    isSharedChannel: true,
    isOwnerRequester: false,
    personalMemoryAllowed: false
  }
}

type Requester = { kind: 'owner' } | { kind: 'member'; userId: string }
type RequesterRead =
  | { kind: 'ok'; requester: Requester }
  | { kind: 'empty' }
  | { kind: 'conflict' }
  | { kind: 'invalid' }

type RequesterCriteria = {
  source: ConnectorSource | 'orca'
  workspaceId: string | null
  allowOwner: boolean
  memberMatches?: (userId: string) => boolean
}

function isVerifiedPerson(asker: BotRequestPerson, criteria: RequesterCriteria): boolean {
  return (
    asker.userId.length > 0 &&
    (asker.role === 'owner' || asker.role === 'member') &&
    asker.source === criteria.source &&
    asker.workspaceId === criteria.workspaceId
  )
}

function readRequester(
  askers: readonly BotRequestAsker[],
  criteria: RequesterCriteria
): RequesterRead {
  if (askers.length === 0) {
    return { kind: 'empty' }
  }
  let owner = false
  let member: string | null = null
  for (const asker of askers) {
    if (asker.kind === 'owner') {
      if (!criteria.allowOwner) {
        return { kind: 'invalid' }
      }
      owner = true
      continue
    }
    if (asker.kind !== 'person' || !isVerifiedPerson(asker, criteria)) {
      return { kind: 'invalid' }
    }
    if (asker.role === 'owner') {
      if (!criteria.allowOwner) {
        return { kind: 'invalid' }
      }
      owner = true
      continue
    }
    if (criteria.memberMatches && !criteria.memberMatches(asker.userId)) {
      return { kind: 'invalid' }
    }
    if (member !== null && member !== asker.userId) {
      return { kind: 'conflict' }
    }
    member = asker.userId
  }
  if (owner && member !== null) {
    return { kind: 'conflict' }
  }
  if (owner) {
    return { kind: 'ok', requester: { kind: 'owner' } }
  }
  if (member !== null) {
    return { kind: 'ok', requester: { kind: 'member', userId: member } }
  }
  return { kind: 'invalid' }
}

function scope(
  chatVisibility: Exclude<BotMemoryChatVisibility, 'unknown'>,
  fields: {
    isSharedChannel: boolean
    isOwnerRequester: boolean
    requesterId?: string
    externalWorkspaceId?: string
    externalChannelId?: string
  }
): BotMemoryChatScope {
  return {
    chatVisibility,
    ...fields,
    personalMemoryAllowed: chatVisibility === 'private-home'
  }
}

function privateHomeScope(external?: {
  externalWorkspaceId: string
  externalChannelId: string
}): BotMemoryChatScope {
  return scope('private-home', {
    isSharedChannel: false,
    isOwnerRequester: true,
    requesterId: 'owner',
    ...external
  })
}

function sharedChannelScope(
  externalWorkspaceId: string,
  externalChannelId: string,
  requester: Requester
): BotMemoryChatScope {
  return scope('shared-channel', {
    isSharedChannel: true,
    isOwnerRequester: requester.kind === 'owner',
    requesterId: requester.kind === 'owner' ? 'owner' : requester.userId,
    externalWorkspaceId,
    externalChannelId
  })
}

function nonOwnerScope(
  requesterId: string,
  external?: { externalWorkspaceId: string; externalChannelId: string }
): BotMemoryChatScope {
  return scope('non-owner', {
    isSharedChannel: false,
    isOwnerRequester: false,
    requesterId,
    ...external
  })
}

function classifyWithoutLinks(evidence: {
  bot: BotMemoryChatScopeBot
  sessionId: string
  homeOf: BotHomeOf | null
  askers: readonly BotRequestAsker[]
}): BotMemoryChatScope {
  const { bot, sessionId, homeOf, askers } = evidence
  const ownerExact = bot.chatSessionId === sessionId
  const shared = Boolean(bot.shares?.length || bot.members.length)
  if (ownerExact && !shared) {
    const read = readRequester(askers, {
      source: 'orca',
      workspaceId: null,
      allowOwner: true
    })
    if (read.kind === 'empty' || (read.kind === 'ok' && read.requester.kind === 'owner')) {
      return privateHomeScope()
    }
    return unknownBotMemoryChatScope()
  }
  if (homeOf !== null && homeOf !== 'owner' && !ownerExact) {
    const read = readRequester(askers, {
      source: 'orca',
      workspaceId: null,
      allowOwner: false,
      memberMatches: (userId) => userId === homeOf.accountId
    })
    if (read.kind === 'ok' && read.requester.kind === 'member') {
      return scope('non-owner', {
        isSharedChannel: false,
        isOwnerRequester: false,
        requesterId: read.requester.userId
      })
    }
  }
  return unknownBotMemoryChatScope()
}

function classifySlackLink(
  bot: BotMemoryChatScopeBot,
  sessionId: string,
  link: ExternalConversationLink,
  askers: readonly BotRequestAsker[],
  requesterPlaceId: string | undefined
): BotMemoryChatScope {
  const place = slackPlaceOfConversation(link)
  if (!place || (requesterPlaceId !== undefined && requesterPlaceId !== place.channelId)) {
    return unknownBotMemoryChatScope()
  }
  const read = readRequester(askers, {
    source: 'slack',
    workspaceId: place.teamId,
    allowOwner: true
  })
  if (read.kind !== 'ok') {
    return unknownBotMemoryChatScope()
  }
  const opener = link.opener
  const channelThread = isSlackChannelThread(link)
  const openerConflicts =
    opener &&
    ((opener.dm === true && channelThread) ||
      (!channelThread &&
        ((opener.role === 'owner' && read.requester.kind !== 'owner') ||
          (opener.role === 'member' && read.requester.kind === 'owner'))))
  if (openerConflicts) {
    return unknownBotMemoryChatScope()
  }
  const external = {
    externalWorkspaceId: place.teamId,
    externalChannelId: place.channelId
  }
  if (channelThread) {
    return sharedChannelScope(place.teamId, place.channelId, read.requester)
  }
  if (read.requester.kind === 'owner') {
    return bot.chatSessionId === sessionId && !bot.shares?.length && !bot.members.length
      ? privateHomeScope(external)
      : unknownBotMemoryChatScope()
  }
  return nonOwnerScope(read.requester.userId, external)
}

export function classifyBotMemoryChatScope(
  evidence: BotMemoryChatScopeEvidence
): BotMemoryChatScope {
  const { bot, sessionId, homeOf, links, askers, requesterPlaceId } = evidence
  if (!bot || !links || !askers) {
    return unknownBotMemoryChatScope()
  }
  if (links.length > 1) {
    return unknownBotMemoryChatScope()
  }
  if (links.length === 0) {
    return classifyWithoutLinks({ bot, sessionId, homeOf, askers })
  }
  const link = links[0]!
  if (link.source !== 'slack' || link.sessionId !== sessionId) {
    return unknownBotMemoryChatScope()
  }
  return classifySlackLink(bot, sessionId, link, askers, requesterPlaceId)
}

export function providerSupportsSharedChannelIsolation(
  capabilities: { sharedChannelIsolation?: boolean } | null | undefined
): boolean {
  return capabilities?.sharedChannelIsolation === true
}

export function isVerifiedBotMemoryChatIdentity(scope: BotMemoryChatScope): boolean {
  if (scope.chatVisibility === 'private-home') {
    return scope.personalMemoryAllowed && scope.isOwnerRequester && !scope.isSharedChannel
  }
  if (scope.chatVisibility === 'shared-channel') {
    return (
      scope.isSharedChannel &&
      !scope.personalMemoryAllowed &&
      Boolean(scope.externalWorkspaceId) &&
      Boolean(scope.externalChannelId) &&
      Boolean(scope.requesterId)
    )
  }
  if (scope.chatVisibility === 'non-owner') {
    const external =
      scope.externalWorkspaceId !== undefined || scope.externalChannelId !== undefined
    return (
      !scope.personalMemoryAllowed &&
      !scope.isOwnerRequester &&
      Boolean(scope.requesterId) &&
      (!external || (Boolean(scope.externalWorkspaceId) && Boolean(scope.externalChannelId)))
    )
  }
  return false
}

export function botMemoryChatScopeAllowsProvider(
  scope: BotMemoryChatScope,
  sharedChannelIsolation: boolean
): boolean {
  if (!isVerifiedBotMemoryChatIdentity(scope)) {
    return false
  }
  return scope.chatVisibility === 'private-home'
    ? true
    : sharedChannelIsolation && !scope.personalMemoryAllowed
}
