export const AGENT_SESSION_SUBAGENT_ASSIGNMENT_CAPABILITY =
  'agent-session.subagent-assignment.v1' as const

export type AgentSessionSubagentAssignmentRead = {
  sessionId: string
  agentId: string
  rosterItemId: string
}

export type AgentSessionSubagentAssignment = { prompt: string | null }
