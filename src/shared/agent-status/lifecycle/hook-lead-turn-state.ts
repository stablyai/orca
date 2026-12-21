import type { AgentStatusIpcPayload } from '../contracts/agent-status-ipc-payload'
import type { HostTurnRecord } from '../../agent-hook-listener/listener-event'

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
    hostTurn?: HostTurnRecord
    turnEndCarried?: true
  }
): HookTurnState | null {
  const lead = hookLeadTurnState(row)
  if (lead === 'permission' || lead === 'working') {
    return lead
  }
  // A restored done needs the completed turn it ended; a legacy row without one may be a predecessor's.
  if (row.turnEndedAt === undefined) {
    return null
  }
  if (lead === 'done') {
    return 'done'
  }
  return row.state === 'done' &&
    (row.mainAgent?.state ?? row.state) === 'done' &&
    row.sessionBoundary === true &&
    !isSessionBoundaryEventName(row.hookEventName) &&
    row.turnEndCarried !== true &&
    !carriedTurnEnd(row.hostTurn)
    ? 'done'
    : null
}

/** A session start or end restates the row it replaced, including that turn's end; the rest is not
 *  this session's. A normal turn end without a boundary is `hookLeadTurnState`'s job, so spelling
 *  `agent_end` here only rejects a boundary restatement. */
export function isSessionBoundaryEventName(name: string | undefined): boolean {
  return name !== undefined && /^(?:on[_-])?session[_-]?(?:start|end)$|^agent[_-]?end$/i.test(name)
}

/** A carried end came from a session boundary, or has no completed turn for the row's own turn key. */
export function carriedTurnEnd(hostTurn: HostTurnRecord | undefined): boolean {
  return (
    hostTurn !== undefined &&
    (hostTurn.boundary === true ||
      hostTurn.completed === undefined ||
      hostTurn.completed.turnKey !== hostTurn.currentTurnKey)
  )
}
