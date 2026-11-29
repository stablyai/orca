import type { AgentStatusState, AgentWaitKind } from '../contracts/agent-status-types'
import { isAskUserQuestionTool } from './agent-question-answered-intent'

/** Kind of the human wait an event starts. Event names decide, not toolName: toolName carries over from earlier tools. */
export function hookWaitKind(
  eventName: unknown,
  toolName: string | undefined,
  notificationType?: unknown
): AgentWaitKind | undefined {
  if (eventName === 'Elicitation' || notificationType === 'elicitation_dialog') {
    return 'question'
  }
  if (isAskUserQuestionTool(toolName)) {
    return 'question'
  }
  if (eventName === 'PermissionRequest' || notificationType === 'permission_prompt') {
    return 'approval'
  }
  return undefined
}

/** A waiting row re-published from a cached snapshot keeps the kind its wait started with. */
export function carryWaitKind(
  next: { state: AgentStatusState; waitKind?: AgentWaitKind },
  previous: { state: AgentStatusState; waitKind?: AgentWaitKind } | undefined
): AgentWaitKind | undefined {
  if (next.state !== 'waiting') {
    return undefined
  }
  return next.waitKind ?? (previous?.state === 'waiting' ? previous.waitKind : undefined)
}
