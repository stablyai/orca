import type { AgentStatusEntry } from '../agent-status/contracts/agent-status-types'
import { agentTypeToIconAgent } from '../agent-status/presentation/agent-type-icon-agent'
import { isRegisteredCustomAgentId } from '../agent-status/presentation/custom-agent-label-registry'
import { isCustomCliAgentId } from '../agent-status/process/custom-cli-process-registry'

type ProgramStatusRowSource = Pick<
  AgentStatusEntry,
  'state' | 'sessionBoundary' | 'agentType' | 'programStatus' | 'observation'
>

/** A row a generic OSC 7501 program reported, not a real agent (claude, codex, …). */
export function isProgramStatusRow(
  entry: Partial<Pick<AgentStatusEntry, 'agentType' | 'programStatus' | 'observation'>>
): boolean {
  if (
    agentTypeToIconAgent(entry.agentType) ||
    (entry.agentType &&
      (isCustomCliAgentId(entry.agentType) || isRegisteredCustomAgentId(entry.agentType)))
  ) {
    return false
  }
  // Why the origin fallback: facets are live-only (a restart drops them); only OSC writes a non-agent `osc` row.
  return entry.programStatus !== undefined || entry.observation?.origin === 'osc'
}

/** A finished program's result the command-finished drop keeps (not an interrupted program's). */
export function isRetainedProgramResult(entry: ProgramStatusRowSource): boolean {
  if (entry.state !== 'done' || entry.sessionBoundary === true || !isProgramStatusRow(entry)) {
    return false
  }
  const facetState = entry.programStatus?.state
  return facetState === undefined || facetState === 'done' || facetState === 'error'
}
