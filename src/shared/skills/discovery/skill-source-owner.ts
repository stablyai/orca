import type { AgentType } from '../../agent-status/contracts/agent-status-types'

// COMPAT(skill-source-owner): hosts that send no `owner` scan these folders; remove once hosts before v1.4.147 are refused.
const OWNER_BY_SOURCE_ID: ReadonlyMap<string, AgentType> = new Map([
  ['home-codex', 'codex'],
  ['codex-plugin-cache', 'codex'],
  ['home-claude', 'claude'],
  ['home-grok', 'grok'],
  ['home-opencode', 'opencode'],
  ['home-pi', 'pi'],
  ['home-gemini', 'gemini'],
  ['home-antigravity', 'antigravity'],
  ['home-cursor', 'cursor']
])

/** The agent a skill folder belongs to; null for the `.agents/skills` folders that agents share. */
export function skillSourceOwner(source: {
  id: string
  owner?: AgentType | null
}): AgentType | null {
  if (source.owner !== undefined) {
    return source.owner
  }
  return (
    OWNER_BY_SOURCE_ID.get(source.id) ?? (source.id.startsWith('repo-claude-') ? 'claude' : null)
  )
}
