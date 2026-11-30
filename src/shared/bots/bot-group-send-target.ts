import type { Bot } from '../bot-types'
import type { BotGroup } from './bot-group-schema'
import { roomNamed } from './bot-group-mentions'

/** Who a room's post reaches: the room, the revision whose members and Replies setting it was
 *  written for, and the names its mentions resolve against. A rename can turn `@Ada` into plain
 *  text that reaches every member, so a send armed for one target never posts to another. */
export function botGroupSendTarget(
  groupId: string,
  threadId: string | undefined,
  group: Pick<BotGroup, 'revision' | 'members' | 'remoteMembers'> | undefined,
  bots: readonly Pick<Bot, 'id' | 'name'>[]
): string {
  // By id, so a catalog that lists the same bots in another order is the same target.
  const names = group
    ? roomNamed(group, bots)
        .map(({ id, name }) => [id, name])
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    : null
  return JSON.stringify([groupId, threadId ?? null, group?.revision ?? null, names])
}
