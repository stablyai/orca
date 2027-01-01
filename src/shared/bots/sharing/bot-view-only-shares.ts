// The people a bot is shared with as View only (Bot.viewOnlyShares), kept apart from Bot.shares: a build
// that predates them, and every reader of Bot.shares, gives them nothing.
import {
  BOT_MAX_SHARES,
  BOT_SHARES_FULL,
  botShareUsable,
  normalizeShareEmail,
  withBotShareInvites,
  withBotShareResolved,
  type BotAccountShare,
  type BotShare
} from './bot-team-shares'
import { isTeamShareId } from './bot-share-role'

export type BotShareLists = {
  shares?: readonly BotShare[]
  viewOnlyShares?: readonly BotShare[]
}
export type BotShareListName = keyof BotShareLists
export type BotShareListsEdit = { shares?: BotShare[]; viewOnlyShares?: BotShare[] }

const otherList = (list: BotShareListName): BotShareListName =>
  list === 'shares' ? 'viewOnlyShares' : 'shares'
const editOf = (list: BotShareListName, shares: readonly BotShare[]): BotShareListsEdit =>
  list === 'shares' ? { shares: [...shares] } : { viewOnlyShares: [...shares] }

/** Everyone the bot is shared with, on either list: whom Orca Cloud is told about and the owner sees.
 *  Never who may use it. */
export function botInvitedShares(bot: BotShareLists): readonly BotShare[] {
  return bot.viewOnlyShares?.length
    ? [...(bot.shares ?? []), ...bot.viewOnlyShares]
    : (bot.shares ?? [])
}

/** The list a share is on; null once it is on neither. */
export function botShareListOf(bot: BotShareLists, shareId: string): BotShareListName | null {
  if (bot.shares?.some((share) => share.shareId === shareId)) {
    return 'shares'
  }
  return bot.viewOnlyShares?.some((share) => share.shareId === shareId) ? 'viewOnlyShares' : null
}

/** What `edit` changes on the list `shareId` is on; nothing when it is on neither or stays as it was. */
export function withBotShareListEdited(
  bot: BotShareLists,
  shareId: string,
  edit: (shares: readonly BotShare[]) => readonly BotShare[]
): BotShareListsEdit {
  const list = botShareListOf(bot, shareId)
  const saved = list ? (bot[list] ?? []) : []
  const next = edit(saved)
  return list && next !== saved ? editOf(list, next) : {}
}

/** Whether a View only entry holds this person, by account or, until its invite resolves, by email. It
 *  is a limit: answered or not, nothing a team gives them counts until the owner removes it. */
export function viewOnlyLimits(
  bot: Pick<BotShareLists, 'viewOnlyShares'> | undefined,
  person: { accountId?: string; email?: string }
): boolean {
  return (
    bot?.viewOnlyShares?.some((share) =>
      share.kind === 'account' ? share.accountId === person.accountId : share.email === person.email
    ) ?? false
  )
}

/** A share through the team of somebody a View only entry limits: it gives nothing, and is ended. */
export function isLimitedTeamShare(
  bot: Pick<BotShareLists, 'viewOnlyShares'> | undefined,
  share: BotShare
): boolean {
  return isTeamShareId(share.shareId) && viewOnlyLimits(bot, share)
}

/** Invites on `list` for each email on neither list; throws BOT_SHARES_FULL past the cap both share. Who
 *  has the bot through the team alone can still be added as View only, which ends that. */
export function withBotInvitesOn(
  bot: BotShareLists,
  list: BotShareListName,
  emails: readonly string[],
  mint: () => { shareId: string; addedAt: number }
): BotShareListsEdit {
  const elsewhere = bot[otherList(list)] ?? []
  const listed = new Set(
    elsewhere.flatMap((share) => (isTeamShareId(share.shareId) ? [] : [share.email]))
  )
  const next = withBotShareInvites(
    bot[list] ?? [],
    emails.filter((email) => !listed.has(normalizeShareEmail(email))),
    mint
  )
  if (next.length > (bot[list]?.length ?? 0) && next.length + elsewhere.length > BOT_MAX_SHARES) {
    throw new Error(BOT_SHARES_FULL)
  }
  return editOf(list, next)
}

/** `withBotShareResolved` on the list that holds the invite. An account already on the other list by hand
 *  keeps the access it has, and this invite goes. */
export function withBotShareListResolved(
  bot: BotShareLists,
  resolved: Parameters<typeof withBotShareResolved>[1]
): BotShareListsEdit | null {
  const list = botShareListOf(bot, resolved.shareId)
  const saved = list ? (bot[list] ?? []) : []
  const next = withBotShareResolved(saved, resolved)
  if (!list || next === null) {
    return null
  }
  const invite = saved.some(
    (share) => share.kind === 'invite' && share.shareId === resolved.shareId
  )
  const elsewhere = bot[otherList(list)]?.some(
    (share) =>
      share.kind === 'account' &&
      share.accountId === resolved.accountId &&
      !isTeamShareId(share.shareId)
  )
  if (invite && elsewhere) {
    return editOf(
      list,
      saved.filter((share) => share.shareId !== resolved.shareId)
    )
  }
  return next === saved ? {} : editOf(list, next)
}

/** Whether the account may only read the bot's page. Never for one on `shares` by hand, usable there or
 *  not; a share through the team doesn't count beside it. */
export function botViewOnlyFor(bot: BotShareLists | undefined, accountId: string): boolean {
  const theirs = (share: BotShare): share is BotAccountShare =>
    share.kind === 'account' && share.accountId === accountId
  return (
    !bot?.shares?.some((share) => theirs(share) && !isTeamShareId(share.shareId)) &&
    (bot?.viewOnlyShares?.some((share) => theirs(share) && botShareUsable(share)) ?? false)
  )
}

/** The view-only people as they count: one also on Bot.shares by hand, as after an older Orca invited
 *  them there, is on that list alone. */
export function viewOnlySharesBeside(
  shares: readonly BotShare[],
  viewOnly: readonly BotShare[]
): BotShare[] {
  const same = (one: BotShare, other: BotShare) =>
    one.shareId === other.shareId ||
    one.email === other.email ||
    (one.kind === 'account' && other.kind === 'account' && one.accountId === other.accountId)
  const byHand = shares.filter((share) => !isTeamShareId(share.shareId))
  return viewOnly.filter((share) => !byHand.some((other) => same(share, other)))
}
