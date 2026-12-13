// How people and their Homes are named in the app: display names, teammates and "<Name>’s Home".
import { OWNER_VIEW_ACCOUNT } from '../workspace/identity/person-workspace-key'
import type { Bot } from '../bot-types'
import type { BotAccountShare } from './bot-team-shares'
import {
  BOT_HOME_NAME,
  BOT_TEAMMATE_FALLBACK_NAME,
  botShareGivenName,
  type BotHomeOf
} from './bot-home-of'

/** Display name when present, else email, else null when neither is set. In-app display only. */
export function botAccountDisplayName(
  account:
    | { displayName?: string | null; name?: string | null; email?: string | null }
    | null
    | undefined
): string | null {
  return account?.displayName?.trim() || account?.name?.trim() || account?.email?.trim() || null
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
