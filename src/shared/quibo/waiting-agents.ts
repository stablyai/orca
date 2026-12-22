const WAITS_FOR_PERSON = new Set(['needs-approval', 'needs-owner'])

export const waitsForPerson = (ticketStatus: string): boolean => WAITS_FOR_PERSON.has(ticketStatus)

/** The engine's own slot rule: a run that waits for a person keeps its claim but uses no slot. */
export function countEngineAgents(
  tickets: readonly { id: string; status: string }[],
  claims: readonly { ticketId: string }[]
): { running: number; waiting: number } {
  const statusById = new Map(tickets.map(({ id, status }) => [id, status]))
  const waiting = claims.filter(({ ticketId }) =>
    waitsForPerson(statusById.get(ticketId) ?? 'running')
  ).length
  const runningTickets = tickets.filter(({ status }) => status === 'running').length
  return { running: Math.max(claims.length - waiting, runningTickets), waiting }
}
