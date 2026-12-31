// Whose Home Chat an agent's chat is: each person the agent works with has one. The owner's pointer is
// Bot.chatSessionId; a teammate's is homeSessionId on their account share. The only module that knows.
import { OWNER_VIEW_ACCOUNT } from '../../workspace/identity/person-workspace-key'
import type { Bot, BotAgent } from '../../bot-types'
import type { AutomationBotTarget } from '../../automation-bot-target'
import {
  OWNER_ACTS_FOR,
  shareOwnsChat,
  type BotRequestAsker,
  type BotRequestPerson
} from '../access/bot-acts-for'
import { botShareUsable, type BotAccountShare, type BotShare } from '../sharing/bot-team-shares'

export type BotHomeOf = 'owner' | { accountId: string }

/** A person's Home session and the agent it belongs to. */
export type BotHomePointer = { sessionId: string; agent: BotAgent }

type HomeBot = Pick<Bot, 'chatSessionId' | 'shares'> & Partial<Pick<Bot, 'shareViewer'>>

/** The home chat title Orca gives an agent's Chat; the owner's Home keeps it. */
export const BOT_HOME_NAME = 'Home'

function usableAccountShare(bot: Pick<Bot, 'shares'>, accountId: string): BotAccountShare | null {
  const share = bot.shares?.find(
    (entry): entry is BotAccountShare => entry.kind === 'account' && entry.accountId === accountId
  )
  return share && botShareUsable(share) ? share : null
}

/** The Home session id, null until first opened (or while that teammate's share is gone). */
export function botHome(bot: HomeBot, of: BotHomeOf): string | null {
  if (of === 'owner') {
    return bot.chatSessionId
  }
  const viewer = bot.shareViewer
  // A teammate's copy has no share list: its own Home is its pointer, another's as its host named it.
  if (viewer && !bot.shares) {
    if (of.accountId === OWNER_VIEW_ACCOUNT) {
      return viewer.ownerHomeSessionId ?? null
    }
    return viewer.accountId === of.accountId
      ? bot.chatSessionId
      : (viewer.teammates.find((person) => person.accountId === of.accountId)?.homeSessionId ??
          null)
  }
  return usableAccountShare(bot, of.accountId)?.homeSessionId ?? null
}

/** The agent that person's Home belongs to; undefined while unrecorded (a legacy or older-host Home). */
export function botHomeAgent(
  bot: Pick<Bot, 'chatAgent' | 'shares'>,
  of: BotHomeOf
): BotAgent | undefined {
  if (of === 'owner') {
    return bot.chatAgent
  }
  const share = usableAccountShare(bot, of.accountId)
  const home = share?.homeAgent
  return home && home.sessionId === share.homeSessionId ? home.agent : undefined
}

/** Every Home made so far: the owner's first, then each usable account share's. A teammate's copy
 *  reads the owner's and teammates' Homes from `shareViewer`, as `botHome` does. */
export function botHomes(bot: HomeBot): { of: BotHomeOf; sessionId: string; name?: string }[] {
  const homes: { of: BotHomeOf; sessionId: string; name?: string }[] = bot.chatSessionId
    ? [{ of: 'owner', sessionId: bot.chatSessionId }]
    : []
  const viewer = bot.shareViewer
  if (viewer && !bot.shares) {
    const seen = new Set(homes.map((home) => home.sessionId))
    const others = [
      ...(viewer.ownerHomeSessionId
        ? [{ accountId: OWNER_VIEW_ACCOUNT, sessionId: viewer.ownerHomeSessionId }]
        : []),
      ...viewer.teammates.flatMap((person) =>
        person.homeSessionId
          ? [{ accountId: person.accountId, sessionId: person.homeSessionId }]
          : []
      )
    ]
    for (const { accountId, sessionId } of others) {
      if (!seen.has(sessionId)) {
        seen.add(sessionId)
        homes.push({ of: { accountId }, sessionId, name: botSharePersonName(bot, accountId) })
      }
    }
    return homes
  }
  const teammates = (bot.shares ?? []).flatMap((share) =>
    share.kind === 'account' && botShareUsable(share) && share.homeSessionId
      ? [
          {
            of: { accountId: share.accountId },
            sessionId: share.homeSessionId,
            name: botShareGivenName(bot, share.accountId)
          }
        ]
      : []
  )
  return [...homes, ...teammates]
}

/** Whether that person may have a Home: the owner always; a teammate while their share is usable. */
export function botHomeOpenable(bot: Pick<Bot, 'shares'>, of: BotHomeOf): boolean {
  return of === 'owner' || usableAccountShare(bot, of.accountId) !== null
}

/** Each Home's /clear root, by whose Home it is. */
export function botHomeRoots(
  bot: HomeBot,
  rootOf: (sessionId: string) => string
): Map<string, BotHomeOf> {
  return new Map(botHomes(bot).map((home) => [rootOf(home.sessionId), home.of]))
}

/** The saved edit naming `home` as that person's Home (a new one stamped with `now`); throws
 *  bot_not_shared when their share is gone or declined, so a Home write never brings back a removed row. */
export function withBotHome(
  bot: HomeBot,
  of: BotHomeOf,
  { sessionId, agent }: BotHomePointer,
  now = Date.now()
): Pick<Bot, 'chatSessionId' | 'chatAgent' | 'chatStartedAt'> | Pick<Bot, 'shares'> {
  if (of === 'owner') {
    return {
      chatSessionId: sessionId,
      chatAgent: agent,
      ...(bot.chatSessionId === sessionId ? {} : { chatStartedAt: now })
    }
  }
  const share = usableAccountShare(bot, of.accountId)
  if (!share) {
    throw new Error('bot_not_shared')
  }
  return {
    shares: bot.shares?.map((entry) =>
      entry === share
        ? {
            ...share,
            homeSessionId: sessionId,
            homeAgent: { sessionId, agent },
            ...(share.homeSessionId === sessionId ? {} : { homeStartedAt: now })
          }
        : entry
    )
  }
}

/** When that person's Home (`botHome`) began, as `withBotHome` stamped it; undefined when unrecorded. */
export function botHomeStartedAt(
  bot: Pick<Bot, 'chatStartedAt' | 'shares'> & Partial<Pick<Bot, 'shareViewer'>>,
  of: BotHomeOf
): number | undefined {
  if (of === 'owner') {
    return bot.chatStartedAt
  }
  const viewer = bot.shareViewer
  if (viewer && !bot.shares) {
    if (of.accountId === OWNER_VIEW_ACCOUNT) {
      return viewer.ownerHomeStartedAt
    }
    return viewer.accountId === of.accountId
      ? bot.chatStartedAt
      : viewer.teammates.find((person) => person.accountId === of.accountId)?.homeStartedAt
  }
  return usableAccountShare(bot, of.accountId)?.homeStartedAt
}

/** Stamps `agent` on every existing Home whose agent was never recorded, before `bot.agent` moves away. */
export function withUnrecordedBotHomeAgents(bot: Bot, agent: BotAgent): Bot {
  const needsOwner = bot.chatSessionId !== null && bot.chatAgent === undefined
  const needsShare = (share: BotShare): share is BotAccountShare & { homeSessionId: string } =>
    share.kind === 'account' &&
    botShareUsable(share) &&
    Boolean(share.homeSessionId) &&
    share.homeAgent?.sessionId !== share.homeSessionId
  const sharesChanged = Boolean(bot.shares?.some(needsShare))
  if (!needsOwner && !sharesChanged) {
    return bot
  }
  return {
    ...bot,
    ...(needsOwner ? { chatAgent: agent } : {}),
    ...(sharesChanged && bot.shares
      ? {
          shares: bot.shares.map((share) =>
            needsShare(share)
              ? { ...share, homeAgent: { sessionId: share.homeSessionId, agent } }
              : share
          )
        }
      : {})
  }
}

/** The shares with every Home pointer to a deleted session cleared: a pointer only names a chat that
 *  exists. The same `shares` back when none names one. */
export function withoutBotHome(
  bot: Pick<Bot, 'shares'>,
  deletedSessionIds: ReadonlySet<string>
): Pick<Bot, 'shares'> {
  const named = (share: BotShare) =>
    share.kind === 'account' &&
    share.homeSessionId !== undefined &&
    deletedSessionIds.has(share.homeSessionId)
  if (!bot.shares?.some(named)) {
    return { shares: bot.shares }
  }
  return {
    shares: bot.shares.map((share) => {
      if (!named(share) || share.kind !== 'account') {
        return share
      }
      const { homeSessionId: _gone, homeAgent: _goneAgent, ...rest } = share
      return rest
    })
  }
}

/** Whose Home a chat acting for `actsFor` falls back to: the usable teammate it acts for alone, else the owner. */
export function botHomeOfActsFor(
  bot: Pick<Bot, 'shares'>,
  actsFor: readonly BotRequestAsker[]
): BotHomeOf {
  const share = bot.shares?.find(
    (entry): entry is BotAccountShare =>
      entry.kind === 'account' && botShareUsable(entry) && shareOwnsChat(actsFor, entry.accountId)
  )
  return share ? { accountId: share.accountId } : 'owner'
}

/** A key per person, for locks and maps. */
export function botHomeKey(of: BotHomeOf): string {
  return of === 'owner' ? 'owner' : `account:${of.accountId}`
}

export function sameBotHome(left: BotHomeOf, right: BotHomeOf): boolean {
  return botHomeKey(left) === botHomeKey(right)
}

/** Display name when present, else email, else null when neither is set. In-app display only. */
export function botAccountDisplayName(
  account:
    | { displayName?: string | null; name?: string | null; email?: string | null }
    | null
    | undefined
): string | null {
  return account?.displayName?.trim() || account?.name?.trim() || account?.email?.trim() || null
}

/** A teammate with no name or email, as anyone sees them. */
export const BOT_TEAMMATE_FALLBACK_NAME = 'Teammate'

/** A teammate by display name alone, never their email: for outbound text (Linear/Google
 *  attribution, mirrored Slack posts), agent prompts/mail, and stored device records. */
export function botShareGivenName(bot: Pick<Bot, 'shares'>, accountId: string): string {
  const share = bot.shares?.find(
    (entry): entry is BotAccountShare => entry.kind === 'account' && entry.accountId === accountId
  )
  return share?.name?.trim() || BOT_TEAMMATE_FALLBACK_NAME
}

/** A teammate by display name, else email, as their share row names them (in-app display only);
 *  on a teammate's copy, which has no share list, as its host named them (`shareViewer`), the owner
 *  too (`OWNER_VIEW_ACCOUNT`). Unnamed with no email falls back to a plain label. */
export function botSharePersonName(
  bot: Pick<Bot, 'shares'> & Partial<Pick<Bot, 'shareViewer'>>,
  accountId: string
): string {
  const share = bot.shares?.find(
    (entry): entry is BotAccountShare => entry.kind === 'account' && entry.accountId === accountId
  )
  const viewer = bot.shareViewer
  return (
    botAccountDisplayName(share) ||
    (accountId === OWNER_VIEW_ACCOUNT ? viewer?.ownerName || BOT_OWNER_FALLBACK_NAME : undefined) ||
    viewer?.teammates.find((person) => person.accountId === accountId)?.name ||
    BOT_TEAMMATE_FALLBACK_NAME
  )
}

/** A teammate of one of `bots` by their share row (`botSharePersonName`); a teammate's own workspace
 *  (`person:`) and tab list both name one by agent and account. */
export function teammatePersonName(
  bots: readonly Pick<Bot, 'id' | 'shares'>[],
  teammate: { botId: string; accountId: string }
): string {
  const bot = bots.find((entry) => entry.id === teammate.botId)
  return bot ? botSharePersonName(bot, teammate.accountId) : teammate.accountId
}

/** "<Name>’s Home": another person's Home, as anyone but its person reads it. */
export function personHomeName(person: string): string {
  return `${person}’s ${BOT_HOME_NAME}`
}

/** The owner's name to a teammate: their Orca account's, else this (a signed-out host). */
export const BOT_OWNER_FALLBACK_NAME = 'Owner'

/** The owner's Home as a teammate reads it. */
export function ownerHomeName(ownerName: string | null | undefined): string {
  return personHomeName(ownerName?.trim() || BOT_OWNER_FALLBACK_NAME)
}

/** "Home" for the owner's; "<Name>’s Home" for a teammate's (display name only, never email,
 *  because chat record titles reach agent prompts and chat lists). */
export function botHomeName(bot: Pick<Bot, 'shares'>, of: BotHomeOf): string {
  return of === 'owner' ? BOT_HOME_NAME : personHomeName(botShareGivenName(bot, of.accountId))
}

/** Every name an older build may have saved on a teammate's Home ("<name>’s Home", by the name the
 *  share had then: its display name, else its email, else the account id). */
export function legacyTeammateHomeNames(
  bot: Pick<Bot, 'shares'>,
  of: Exclude<BotHomeOf, 'owner'>
): string[] {
  const share = bot.shares?.find(
    (entry): entry is BotAccountShare =>
      entry.kind === 'account' && entry.accountId === of.accountId
  )
  const people = [share?.name, share?.email, of.accountId].filter((name): name is string =>
    Boolean(name)
  )
  return [...new Set(people)].map(personHomeName)
}

/** Whether this chat is the viewer's own Home slot (the owner's Home on their computer, a teammate's on
 *  theirs), shown as "Home" whatever the host named it. A teammate's Home on the owner's computer is
 *  titled by the host's chat records (agent-session-record-home-names.ts), never here. */
export function isOwnBotHome(bot: Pick<Bot, 'chatSessionId'> | null, sessionId: string): boolean {
  return bot !== null && bot.chatSessionId === sessionId
}

/** Whose Home this session is, compared by /clear root; null for any other chat. A renderer has no
 *  resolver and compares ids as they are, as its tab check does. */
export function botHomeOfSession(
  bot: HomeBot,
  sessionId: string,
  rootOf: (sessionId: string) => string = (id) => id
): BotHomeOf | null {
  const root = rootOf(sessionId)
  return botHomes(bot).find((home) => rootOf(home.sessionId) === root)?.of ?? null
}

/** The chat tree's key for a teammate's Home not made yet, which a closed chat's work can still sit under. */
export function botHomePlaceholderId(accountId: string): string {
  return `no-home:${accountId}`
}

/** The account a placeholder row stands for, else null. */
export function botHomePlaceholderAccount(chatId: string): string | null {
  const prefix = botHomePlaceholderId('')
  return chatId.startsWith(prefix) && chatId.length > prefix.length
    ? chatId.slice(prefix.length)
    : null
}

/** The member asker for an account: as its usable row names it (by name alone, never email),
 *  else by its id alone. */
export function botShareAskerOf(bot: Pick<Bot, 'shares'>, accountId: string): BotRequestPerson {
  const share = usableAccountShare(bot, accountId)
  return memberAsker(accountId, share?.name?.trim() || null)
}

function memberAsker(accountId: string, name: string | null): BotRequestPerson {
  return {
    kind: 'person',
    source: 'orca',
    userId: accountId,
    ...(name ? { name } : {}),
    workspaceId: null,
    role: 'member'
  }
}

/** Whom a person's Home acts for: the owner, or that teammate as a member, never with owner powers. */
export function botHomeActsFor(bot: Pick<Bot, 'shares'>, of: BotHomeOf): BotRequestAsker[] {
  return of === 'owner' ? [...OWNER_ACTS_FOR] : [botShareAskerOf(bot, of.accountId)]
}

/** Whom an automation's runs act for: the teammate it was made for, else the owner. */
export function automationActsFor(
  bot: Pick<Bot, 'shares'>,
  target: Pick<AutomationBotTarget, 'home'> | undefined
): BotRequestAsker[] {
  return botHomeActsFor(bot, target?.home ? { accountId: target.home } : 'owner')
}

/** `automationActsFor` as a run's message records it, named through the host's lookup. */
export function runActsFor(
  run: { home?: string },
  personName: (accountId: string) => string | null
): BotRequestAsker[] {
  return run.home ? [memberAsker(run.home, personName(run.home))] : [...OWNER_ACTS_FOR]
}

/** Whose Home an automation's "chat" runs and results use: its stamped teammate, else the chat it was
 *  made in (waits saved before stamping), else the owner. */
export function automationHomeOf(
  target: Pick<AutomationBotTarget, 'home' | 'chat'>,
  homeOfChat: (sessionId: string) => BotHomeOf
): BotHomeOf {
  return target.home
    ? { accountId: target.home }
    : target.chat
      ? homeOfChat(target.chat.sessionId)
      : 'owner'
}
