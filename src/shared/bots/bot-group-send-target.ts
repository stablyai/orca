/** Who a room's post reaches: the room, and the revision whose members and Replies setting it was
 *  written for. Another revision may reach other bots, so a send armed for one never posts to another. */
export function botGroupSendTarget(
  groupId: string,
  threadId: string | undefined,
  revision: number | undefined
): string {
  return JSON.stringify([groupId, threadId ?? null, revision ?? null])
}
