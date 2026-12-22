type MemberQueue = { pausedIds: ReadonlySet<string>; resume: () => Promise<boolean> }

/** The queues of the room's members that a pause holds; a member that left has none. */
export function pausedBotGroupQueues<Member, Queue extends MemberQueue>(
  members: readonly Member[],
  queueOf: (member: Member) => Queue | undefined
): Queue[] {
  return members.flatMap((member) => {
    const queue = queueOf(member)
    return queue && queue.pausedIds.size > 0 ? [queue] : []
  })
}

/** Resumes each on its own, so one that refuses or fails never stops the others. Each reports its own
 *  failure as its chat does, and stays paused. */
export async function resumeBotGroupQueues(
  queues: readonly Pick<MemberQueue, 'resume'>[]
): Promise<boolean> {
  const results = await Promise.allSettled(queues.map(async (queue) => queue.resume()))
  return results.every((result) => result.status === 'fulfilled' && result.value)
}
