const WAITS_FOR_PERSON = new Set(['needs-approval', 'needs-owner'])

export const waitsForPerson = (ticketStatus: string): boolean => WAITS_FOR_PERSON.has(ticketStatus)

/** A claimed ticket whose run waits, for a person or for GitHub, and has no agent working. */
export const claimWaits = (ticketStatus: string): boolean =>
  ticketStatus === 'waiting' || waitsForPerson(ticketStatus)

/** The engine's own slot rule: a run that waits for a person or for GitHub keeps its claim but uses no slot. */
export function countEngineAgents(
  tickets: readonly { id: string; status: string }[],
  claims: readonly { ticketId: string }[]
): { running: number; waiting: number } {
  const statusById = new Map(tickets.map(({ id, status }) => [id, status]))
  const waiting = claims.filter(({ ticketId }) =>
    claimWaits(statusById.get(ticketId) ?? 'running')
  ).length
  const runningTickets = tickets.filter(({ status }) => status === 'running').length
  return { running: Math.max(claims.length - waiting, runningTickets), waiting }
}
