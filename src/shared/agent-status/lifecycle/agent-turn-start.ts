import type { AgentHookSource } from '../../agent-hook-listener/transport/agent-hook-relay'
import { isNewTurnEvent } from '../../agent-hook-listener/provider-event-routing'
import type { AgentStatusState } from '../contracts/agent-status-types'

/** The part of a hook event that decides whether it opens a new turn. */
export type TurnStartEvent = {
  source?: AgentHookSource
  hookEventName?: string
  toolAgentId?: string
  isReplay?: boolean
  providerSessionOnly?: boolean
  opensTurn?: boolean
  hasExplicitPrompt?: boolean
  sessionBoundary?: boolean
}

export type PreviousTurnStart = {
  turnStartedAt?: number
  state: AgentStatusState
}

function opensNewTurn(event: TurnStartEvent): boolean {
  return (
    event.source !== undefined &&
    event.toolAgentId === undefined &&
    event.isReplay !== true &&
    event.providerSessionOnly !== true &&
    (event.opensTurn === true || isNewTurnEvent(event.source, event.hookEventName)) &&
    !(
      event.source === 'codex' &&
      event.hookEventName === 'SessionStart' &&
      !event.hasExplicitPrompt
    )
  )
}

/**
 * When the live turn began. A provider that restarts its own turn while the main agent still works
 * (a model retry, a maintenance pass) keeps the clock; only an explicit prompt opens a new one.
 */
export function resolveTurnStartedAt(
  previous: PreviousTurnStart | undefined,
  event: TurnStartEvent,
  nextState: AgentStatusState,
  at: number
): number | undefined {
  if (!opensNewTurn(event)) {
    // An undated return to work cannot inherit the completed turn's start.
    if (previous?.state === 'done' && nextState !== 'done') {
      return undefined
    }
    return previous?.turnStartedAt
  }
  if (
    event.sessionBoundary !== true &&
    previous?.turnStartedAt !== undefined &&
    previous.state !== 'done' &&
    event.hasExplicitPrompt !== true
  ) {
    return previous.turnStartedAt
  }
  return event.sessionBoundary === true ? undefined : at
}
