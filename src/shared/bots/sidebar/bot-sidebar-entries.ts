import type { BotGroup } from '../groups/bot-group-schema'
import { botGroupMemberBots } from '../groups/bot-group-roster'
import { botHostKey } from '../hosts/bot-host-key'
import { getBotHomes, type BotHomeOwner, type BotPlacedAt } from '../workspaces/bot-homes'

type BotHomeWorkspace = Parameters<typeof getBotHomes>[1][number]

/** Bots that are represented by a group row instead of a standalone Bots row. */
export function botsWithoutGroupMembers<
  B extends { id: string; hostId?: string },
  G extends Pick<BotGroup, 'members' | 'remoteMembers'> & { hostId?: string }
>(bots: readonly B[], groups: readonly G[]): B[] {
  if (groups.length === 0) {
    return [...bots]
  }
  const memberKeys = new Set<string>()
  for (const group of groups) {
    for (const member of botGroupMemberBots(group, bots)) {
      memberKeys.add(botHostKey(member.hostId, member.id))
    }
  }
  return bots.filter((bot) => !memberKeys.has(botHostKey(bot.hostId, bot.id)))
}

/** One row of the Bots section, a bot's or a group's, with its loaded home. */
export type BotSidebarEntry<B, G, W> =
  | { kind: 'bot'; id: string; bot: B; home: W }
  | { kind: 'group'; id: string; group: G; home: W }

/** The Bots section's one list: bots and groups mixed in one saved order, as desktop and phone draw it. */
export function getBotSidebarEntries<
  B extends BotHomeOwner & { id: string },
  G extends BotHomeOwner & { id: string },
  W extends BotHomeWorkspace
>(
  bots: readonly B[],
  groups: readonly G[],
  workspaces: readonly W[],
  placedAt?: BotPlacedAt<BotHomeOwner>
): BotSidebarEntry<B, G, W>[] {
  const owners = [
    ...bots.map((bot) => ({ ...bot, entry: { kind: 'bot' as const, bot } })),
    ...groups.map((group) => ({ ...group, entry: { kind: 'group' as const, group } }))
  ]
  return getBotHomes(owners, workspaces, placedAt).map(({ bot: { entry }, home }) =>
    entry.kind === 'bot'
      ? { kind: 'bot', id: entry.bot.id, bot: entry.bot, home }
      : { kind: 'group', id: entry.group.id, group: entry.group, home }
  )
}

/** A group row's second line: the room's newest post, else who is in it, as a new bot's row says hello. */
export function botGroupRowLine(
  group: Pick<BotGroup, 'latest'>,
  members: readonly { name: string }[],
  ownerName: string
): { text: string; at: number | null } {
  return group.latest
    ? { text: `${group.latest.authorName ?? ownerName}: ${group.latest.text}`, at: group.latest.at }
    : { text: members.map((bot) => bot.name).join(', '), at: null }
}
