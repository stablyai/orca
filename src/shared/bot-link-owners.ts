import { CONNECT_ACCOUNT_CHANGED } from './connectors/connector-cloud-contract'
import {
  botLinearWorkspaces,
  botSlackApps,
  type Bot,
  type BotLinearLink,
  type BotSlackLink
} from './bot-types'

export type BotLinkOwner = { userId: string; email?: string }
export type OwnedLink = { ownerUserId?: string; ownerEmail?: string }

/** Non-null when `link` belongs to a different account than `accountUserId` (null = signed out). */
export function otherAccountOwner(
  link: OwnedLink | null | undefined,
  accountUserId: string | null
): BotLinkOwner | null {
  return link && accountUserId && link.ownerUserId && link.ownerUserId !== accountUserId
    ? { userId: link.ownerUserId, ...(link.ownerEmail ? { email: link.ownerEmail } : {}) }
    : null
}

/** True when `link` may run under `accountUserId` (owned by them, or legacy unstamped). */
export function linkOwnedByAccount(
  link: OwnedLink | null | undefined,
  accountUserId: string | null
): boolean {
  return Boolean(link && accountUserId && (!link.ownerUserId || link.ownerUserId === accountUserId))
}

/** True when `bot` has at least one Slack, Linear or GitHub link owned by `accountUserId`. */
export function botHasConnectorForAccount(
  bot: Pick<Bot, 'slack' | 'slackApps' | 'linear' | 'linearWorkspaces' | 'github'>,
  accountUserId: string | null
): boolean {
  return (
    botSlackApps(bot).some((link) => linkOwnedByAccount(link, accountUserId)) ||
    botLinearWorkspaces(bot).some((link) => linkOwnedByAccount(link, accountUserId)) ||
    linkOwnedByAccount(bot.github, accountUserId)
  )
}

/** True when `links` belong solely to another Orca account than `accountUserId`. */
export function linksBelongToOtherAccount(
  links: readonly OwnedLink[],
  accountUserId: string | null
): boolean {
  return (
    links.some((link) => otherAccountOwner(link, accountUserId) !== null) &&
    !links.some((link) => linkOwnedByAccount(link, accountUserId))
  )
}

/** A link keeps the account it was made under; a new one takes the account signed in now. */
export function stampBotLinkOwners(
  previous: Bot,
  next: Bot,
  accountOwner: () => BotLinkOwner | null
): Bot {
  const stamp = <T extends OwnedLink>(link: T, was: T | undefined): T => {
    const current = accountOwner()
    const ownerUserId = link.ownerUserId ?? was?.ownerUserId ?? current?.userId
    const ownerEmail =
      link.ownerEmail ??
      was?.ownerEmail ??
      (current && ownerUserId === current.userId ? current.email : undefined)
    return ownerUserId ? { ...link, ownerUserId, ...(ownerEmail ? { ownerEmail } : {}) } : link
  }
  const slackApps = botSlackApps(next).map((link): BotSlackLink => {
    const was = botSlackApps(previous).find((entry) => entry.teamId === link.teamId)
    return stamp(link, was)
  })
  const linearWorkspaces = botLinearWorkspaces(next).map((link): BotLinearLink => {
    const was = botLinearWorkspaces(previous).find(
      (entry) => entry.workspaceId === link.workspaceId
    )
    return stamp(link, was)
  })
  return {
    ...next,
    ...(next.slackApps ? { slackApps } : {}),
    slack: slackApps[0] ?? null,
    ...(next.linearWorkspaces ? { linearWorkspaces } : {}),
    linear: linearWorkspaces[0] ?? null,
    github: next.github ? stamp(next.github, previous.github ?? undefined) : null
  }
}

/** Stamps missing owner userId/email on links belonging to `owner`; null when nothing changes. */
export function backfillBotLinkOwners(
  bot: Bot,
  owner: BotLinkOwner
): Pick<Bot, 'slack' | 'slackApps' | 'linear' | 'linearWorkspaces' | 'github'> | null {
  let changed = false
  const fill = <T extends OwnedLink>(link: T): T => {
    if (link.ownerUserId && link.ownerUserId !== owner.userId) {
      return link
    }
    const nextUserId = link.ownerUserId ?? owner.userId
    const nextEmail = link.ownerEmail ?? owner.email
    if (nextUserId === link.ownerUserId && nextEmail === link.ownerEmail) {
      return link
    }
    changed = true
    return { ...link, ownerUserId: nextUserId, ...(nextEmail ? { ownerEmail: nextEmail } : {}) }
  }
  const slackApps = botSlackApps(bot).map(fill)
  const linearWorkspaces = botLinearWorkspaces(bot).map(fill)
  const github = bot.github ? fill(bot.github) : null
  if (!changed) {
    return null
  }
  return {
    ...(bot.slackApps ? { slackApps } : {}),
    slack: slackApps[0] ?? null,
    ...(bot.linearWorkspaces ? { linearWorkspaces } : {}),
    linear: linearWorkspaces[0] ?? null,
    github
  }
}

/** True when `next` drops a Slack, Linear or GitHub link belonging to another account. */
export function removesOtherAccountBotLink(
  previous: Pick<Bot, 'slack' | 'slackApps' | 'linear' | 'linearWorkspaces' | 'github'>,
  next: Pick<Bot, 'slack' | 'slackApps' | 'linear' | 'linearWorkspaces' | 'github'>,
  accountUserId: string | null
): boolean {
  const nextSlack = new Set(botSlackApps(next).map((link) => link.teamId))
  if (
    botSlackApps(previous).some(
      (link) => otherAccountOwner(link, accountUserId) !== null && !nextSlack.has(link.teamId)
    )
  ) {
    return true
  }
  const nextLinear = new Set(botLinearWorkspaces(next).map((link) => link.workspaceId))
  if (
    botLinearWorkspaces(previous).some(
      (link) => otherAccountOwner(link, accountUserId) !== null && !nextLinear.has(link.workspaceId)
    )
  ) {
    return true
  }
  return Boolean(
    previous.github && otherAccountOwner(previous.github, accountUserId) !== null && !next.github
  )
}

/** Refuses dropping another account's link, then stamps owners on `next` for `accountOwner`. */
export function applyBotLinkOwners(
  previous: Bot,
  next: Bot,
  accountOwner: () => BotLinkOwner | null
): Bot {
  const owner = accountOwner()
  if (removesOtherAccountBotLink(previous, next, owner?.userId ?? null)) {
    throw new Error(CONNECT_ACCOUNT_CHANGED)
  }
  return stampBotLinkOwners(previous, next, () => owner)
}

/** Backfills missing owner ids/emails across a bot controller's bots and flushes the store; throws on write or flush failure so a switch never leaves unowned links. */
export async function backfillControllerBotLinkOwners(
  bots: {
    list: () => Bot[]
    update: (id: string, patch: (bot: Bot) => Partial<Bot> | null) => Promise<unknown>
    flush: () => Promise<void>
  },
  owner: BotLinkOwner
): Promise<void> {
  let changed = false
  for (const bot of bots.list()) {
    if (backfillBotLinkOwners(bot, owner)) {
      await bots.update(bot.id, (saved) => backfillBotLinkOwners(saved, owner))
      changed = true
    }
  }
  if (changed) {
    await bots.flush()
  }
}

/** The accounts this bot's links were made under; null stands for a link with no recorded owner. */
export function botLinkOwners(bot: Bot): (string | null)[] {
  return [
    ...botSlackApps(bot),
    ...botLinearWorkspaces(bot),
    ...(bot.github ? [bot.github] : [])
  ].map((link) => link.ownerUserId ?? null)
}
