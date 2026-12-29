// Mail for a group's remote members comes home to the room, never to an agent's mailbox.

const BOT_GROUP_ROOM_MAIL_PREFIX = 'bot-group-room:'

/** The address a group's remote members answer to on this computer: the room, never an agent. */
export function botGroupRoomMailAddress(groupId: string): string {
  return `${BOT_GROUP_ROOM_MAIL_PREFIX}${groupId}`
}

/** The group a room mail address names; null for any other address. */
export function botGroupOfRoomMailAddress(handle: string): string | null {
  return handle.startsWith(BOT_GROUP_ROOM_MAIL_PREFIX)
    ? handle.slice(BOT_GROUP_ROOM_MAIL_PREFIX.length) || null
    : null
}

/** The bot's own answer, which carries the question's id; a notice carries none. */
export function isBotAnswer(row: { payload: string | null }, requestId: string): boolean {
  if (!row.payload) {
    return false
  }
  try {
    const payload: unknown = JSON.parse(row.payload)
    return (
      typeof payload === 'object' &&
      payload !== null &&
      'requestId' in payload &&
      payload.requestId === requestId &&
      'botAnswer' in payload
    )
  } catch {
    return false
  }
}
