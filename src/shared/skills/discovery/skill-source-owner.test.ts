import { expect, it } from 'vitest'
import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import { nativeChatSkillsForAgent } from '../../native-chat/input/commands/native-chat-skill-visibility'
import { withSkillSourceOwners, type SkillDiscoveryReply } from './skill-source-owner'
import type { SkillProvider, SkillSourceKind } from './skills'

// Every source a v1.4.146 host lists, with one skill in each, named after the source.
const SOURCES: [string, SkillSourceKind, SkillProvider[]][] = [
  ['home-codex', 'home', ['codex']],
  ['home-agents', 'home', ['agent-skills']],
  ['home-claude', 'home', ['claude']],
  ['codex-plugin-cache', 'plugin', ['codex', 'agent-skills']],
  ['home-grok', 'home', ['agent-skills']],
  ['home-opencode', 'home', ['agent-skills']],
  ['home-pi', 'home', ['agent-skills']],
  ['home-gemini', 'home', ['agent-skills']],
  ['home-antigravity', 'home', ['agent-skills']],
  ['home-cursor', 'home', ['agent-skills']],
  ['repo-agents-1a90420524782117', 'repo', ['agent-skills']],
  ['repo-claude-1a90420524782117', 'repo', ['claude']]
]

const oldReply: SkillDiscoveryReply = {
  scannedAt: 1,
  sources: SOURCES.map(([id, sourceKind, providers]) => ({
    id,
    label: id,
    path: `/${id}`,
    sourceKind,
    providers,
    exists: true
  })),
  skills: SOURCES.map(([id, sourceKind, providers]) => ({
    id,
    name: id,
    description: null,
    providers,
    sourceKind,
    sourceLabel: id,
    rootPath: `/${id}`,
    directoryPath: `/${id}/${id}`,
    skillFilePath: `/${id}/${id}/SKILL.md`,
    installed: true,
    updatedAt: null
  }))
}

const skillsOf = (agent: AgentType): string[] =>
  nativeChatSkillsForAgent(agent, withSkillSourceOwners(oldReply)).map(({ name }) => name)

it('gives each agent its skills from a host that sends no source owner', () => {
  expect(skillsOf('codex')).toEqual([
    'home-codex',
    'home-agents',
    'codex-plugin-cache',
    'repo-agents-1a90420524782117'
  ])
  expect(skillsOf('claude')).toEqual(['home-claude', 'repo-claude-1a90420524782117'])
  expect(skillsOf('pi')).toEqual(['home-agents', 'home-pi', 'repo-agents-1a90420524782117'])
})
