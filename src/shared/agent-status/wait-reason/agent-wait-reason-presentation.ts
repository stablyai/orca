import type { ProgramStatusPresentation } from '../../program-status/presentation'
import type { AgentStatusEntry } from '../contracts/agent-status-types'
import { agentVerdictDisplayMark } from '../lifecycle/agent-main-agent-verdict'
import { agentStopDisplayStatus } from '../lifecycle/agent-stop-display-status'
import type { AgentRowState } from '../presentation/agent-row-decay-state'
import { normalizeAgentWaitReason } from './agent-wait-reason'

type WaitReasonDisplayEntry = Pick<AgentStatusEntry, 'state'> &
  Partial<
    Pick<
      AgentStatusEntry,
      'waitReason' | 'interactivePrompt' | 'pendingPromptIds' | 'mainAgent' | 'interrupted'
    >
  >

/** Resolve an active external wait reason for sidebar display; real questions, approvals, attention, and faults always win. */
export function resolveAgentWaitReasonDisplay(args: {
  entry: WaitReasonDisplayEntry
  state: AgentRowState
  presentation?: ProgramStatusPresentation
}): string | null {
  const { entry, state, presentation } = args
  const reason = normalizeAgentWaitReason(entry.waitReason)
  if (!reason) {
    return null
  }
  if (
    presentation?.attention !== undefined ||
    state === 'waiting' ||
    state === 'blocked' ||
    entry.state === 'waiting' ||
    entry.state === 'blocked' ||
    entry.mainAgent?.state === 'waiting' ||
    entry.mainAgent?.state === 'blocked' ||
    Boolean(entry.interactivePrompt) ||
    (entry.pendingPromptIds?.length ?? 0) > 0
  ) {
    return null
  }
  if (state === 'unverifiable') {
    return null
  }
  if (
    agentStopDisplayStatus({
      working: state === 'working',
      hostStopping: entry.mainAgent?.stopping === true
    }) === 'stopping'
  ) {
    return null
  }
  const verdict = agentVerdictDisplayMark(entry)
  if (verdict === 'failed' || verdict === 'interrupted' || verdict === 'unconfirmed') {
    return null
  }
  return reason
}
