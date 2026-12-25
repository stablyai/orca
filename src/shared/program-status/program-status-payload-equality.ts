import type { ParsedAgentStatusPayload } from '../agent-status/contracts/agent-status-types'
import type { AgentSubagentSnapshot } from '../agent-status/contracts/agent-status-subagent-snapshot'

function sameSubagents(
  a: readonly AgentSubagentSnapshot[] | undefined,
  b: readonly AgentSubagentSnapshot[] | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]
    const right = b[i]
    if (
      left.id !== right.id ||
      left.state !== right.state ||
      left.startedAt !== right.startedAt ||
      left.agentType !== right.agentType ||
      left.description !== right.description
    ) {
      return false
    }
  }
  return true
}

export function sameProjectedPayload(
  a: ParsedAgentStatusPayload,
  b: ParsedAgentStatusPayload
): boolean {
  return (
    a.state === b.state &&
    a.prompt === b.prompt &&
    a.agentType === b.agentType &&
    a.toolInput === b.toolInput &&
    a.lastAssistantMessage === b.lastAssistantMessage &&
    a.sessionBoundary === b.sessionBoundary &&
    a.turnCompletedAt === b.turnCompletedAt &&
    a.mainAgent?.state === b.mainAgent?.state &&
    a.mainAgent?.outcome === b.mainAgent?.outcome &&
    a.mainAgent?.stateStartedAt === b.mainAgent?.stateStartedAt &&
    sameSubagents(a.subagents, b.subagents)
  )
}
