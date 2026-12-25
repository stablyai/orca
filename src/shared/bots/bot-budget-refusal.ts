import type { BotDailyBudgetStatus } from './bot-daily-budget'
import {
  AgentSessionRefusalError,
  refuse
} from '../agent-session/failures/agent-session-wire-refusals'

export function botBudgetAdmissionRefusal(
  status: BotDailyBudgetStatus
): AgentSessionRefusalError | null {
  if (status.reason === 'disabled' || status.reason === 'available') {
    return null
  }
  const exhausted = status.reason === 'budget_exhausted'
  return new AgentSessionRefusalError(
    refuse(
      'agent_session_operation_invalid',
      {
        reason: exhausted ? 'botBudgetExhausted' : 'botBudgetAccountingUnavailable'
      },
      exhausted
        ? `budget_exhausted: bot ${status.botId}; next reset ${status.resetsAt === null ? 'unknown' : new Date(status.resetsAt).toISOString()}`
        : `accounting_unavailable: bot ${status.botId}; coverage begins ${new Date(status.coverageStartedAt).toISOString()}; check budget coverage before retrying`
    )
  )
}

export function isBotBudgetAdmissionRefusal(error: unknown): error is AgentSessionRefusalError {
  return (
    error instanceof AgentSessionRefusalError &&
    error.refusal.code === 'agent_session_operation_invalid' &&
    (error.refusal.details?.reason === 'botBudgetExhausted' ||
      error.refusal.details?.reason === 'botBudgetAccountingUnavailable')
  )
}
