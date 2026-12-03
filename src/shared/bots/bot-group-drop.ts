// Where a dragged bot row lands in the Bots section: between rows (its order), or on a group's row
// (it joins that group).

/** A group's row as the pointer finds it, in the pointer's coordinates. */
export type BotGroupDropRow = {
  /** The group's row key. */
  groupId: string
  /** The computer the group's room is on. */
  hostId: string
  /** Its members' row keys, host-qualified. */
  memberIds: readonly string[]
  left: number
  right: number
  top: number
  bottom: number
}

export type BotGroupDrop =
  /** Joins the group: the row highlights, and the drop adds the bot to its room. */
  | { kind: 'join'; groupId: string }
  /** On a group's row that can't take the bot: the drop does nothing. */
  | { kind: 'blocked'; groupId: string; reason: 'member' | 'other-computer' }
  /** Between rows: a bot in no group keeps its reorder; a member's drop does nothing. */
  | { kind: 'between' }

/** A row's top and bottom quarter stay "between rows", so a drop meant to reorder never joins. */
export const BOT_GROUP_DROP_EDGE_FRACTION = 0.25

export function botGroupDropAt(
  pointer: { x: number; y: number },
  rows: readonly BotGroupDropRow[],
  bot: { id: string; hostId: string }
): BotGroupDrop {
  const row = rows.find(
    (candidate) =>
      pointer.x >= candidate.left &&
      pointer.x < candidate.right &&
      pointer.y >= candidate.top &&
      pointer.y < candidate.bottom
  )
  if (!row) {
    return { kind: 'between' }
  }
  const edge = (row.bottom - row.top) * BOT_GROUP_DROP_EDGE_FRACTION
  if (pointer.y < row.top + edge || pointer.y >= row.bottom - edge) {
    return { kind: 'between' }
  }
  if (row.memberIds.includes(bot.id)) {
    return { kind: 'blocked', groupId: row.groupId, reason: 'member' }
  }
  // bots.groups.update takes only bot ids from the group's own computer.
  if (row.hostId !== bot.hostId) {
    return { kind: 'blocked', groupId: row.groupId, reason: 'other-computer' }
  }
  return { kind: 'join', groupId: row.groupId }
}
