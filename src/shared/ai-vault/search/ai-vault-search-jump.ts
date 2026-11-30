export const SESSION_SEARCH_JUMP_AGENTS = ['claude', 'codex', 'grok', 'omp', 'pi'] as const
const jumpAgents: ReadonlySet<string> = new Set(SESSION_SEARCH_JUMP_AGENTS)

export function isSessionSearchJumpAgent(agent: string): boolean {
  return jumpAgents.has(agent)
}
