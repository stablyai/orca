import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import type { MayLack } from '../../rpc-contract/older-host-reply'
import type { SkillDiscoveryResult, SkillDiscoverySource } from './skills'

export type SkillDiscoveryReply = Omit<SkillDiscoveryResult, 'sources'> & {
  sources: MayLack<SkillDiscoverySource, 'owner'>[]
}

// Every other source those hosts list is a shared folder; `providers` calls six of these shared too.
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

// COMPAT(skill-source-owner): older hosts name the owner only in the source's id; remove once hosts before v1.4.147 are refused.
export function withSkillSourceOwners(reply: SkillDiscoveryReply): SkillDiscoveryResult {
  return {
    ...reply,
    sources: reply.sources.map((source) => ({ ...source, owner: skillSourceOwner(source) }))
  }
}

function skillSourceOwner({ id, owner }: SkillDiscoveryReply['sources'][number]): AgentType | null {
  if (owner !== undefined) {
    return owner
  }
  return OWNER_BY_SOURCE_ID.get(id) ?? (id.startsWith('repo-claude-') ? 'claude' : null)
}
