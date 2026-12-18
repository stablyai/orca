import type { AgentStatusIpcPayload } from '../contracts/agent-status-ipc-payload'

export type HookTurnState = 'done' | 'working' | 'permission'

/** Read the lead's own turn: child completion cannot end it, but child permission waits still block. An ended lead can accept input while children run. */
export function hookLeadTurnState(
  row: Pick<AgentStatusIpcPayload, 'state' | 'mainAgent' | 'sessionBoundary'>
): HookTurnState | null {
  // Why no answer: a session start is not a turn end, and some agents post it before their
  // composer accepts input, so startup readiness stays with the screen and text rules.
  if (row.state === 'done' && row.sessionBoundary === true) {
    return null
  }
  if (row.state === 'waiting' || row.state === 'blocked') {
    return 'permission'
  }
  const lead = row.mainAgent?.state ?? row.state
  return lead === 'done' || lead === 'working' ? lead : 'permission'
}

/** [`hookLeadTurnState`] for a row restored after a restart. A session-boundary `done` that kept a
 *  completed turn is the agent at rest, not a startup: its composer has already accepted a turn, so
 *  a reattached pane may adopt it without the screen rules a session start must wait for. */
export function hookRestoredLeadTurnState(
  row: Pick<AgentStatusIpcPayload, 'state' | 'mainAgent' | 'sessionBoundary'> & {
    turnEndedAt?: number
    hookEventName?: string
    hostTurn?: { currentTurnKey: string; completed?: { turnKey: string } }
  }
): HookTurnState | null {
  return (
    hookLeadTurnState(row) ??
    (row.state === 'done' &&
    row.sessionBoundary === true &&
    row.turnEndedAt !== undefined &&
    !isSessionBoundaryEventName(row.hookEventName) &&
    !carriedTurnEnd(row.hostTurn)
      ? 'done'
      : null)
  )
}

/** A session start or end restates the row it replaced, including that turn's end; the rest is not
 *  this session's. A normal turn end without a boundary is `hookLeadTurnState`'s job, so spelling
 *  `agent_end` here only rejects a boundary restatement. */
function isSessionBoundaryEventName(name: string | undefined): boolean {
  return name !== undefined && /^(?:on[_-])?session[_-]?(?:start|end)$|^agent[_-]?end$/i.test(name)
}

/** A carried end has no completed turn for the row's own current turn key. */
function carriedTurnEnd(
  hostTurn: { currentTurnKey: string; completed?: { turnKey: string } } | undefined
): boolean {
  return (
    hostTurn !== undefined &&
    (hostTurn.completed === undefined || hostTurn.completed.turnKey !== hostTurn.currentTurnKey)
  )
}
