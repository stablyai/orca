import { describe, expect, it } from 'vitest'
import type { DiscoveredSkill, SkillDiscoverySource } from '../../../skills/discovery/skills'
import { isNativeChatSkillForAgent, nativeChatSessionSkills } from './native-chat-skill-visibility'

const AGENTS_HOME = '/home/u/.agents/skills'
const CLAUDE_HOME = '/home/u/.claude/skills'
const KIRO_HOME = '/home/u/.kiro/skills'
const OMP_HOME = '/home/u/.omp/agent/skills'
const HERMES_HOME = '/home/u/.hermes/skills'
const REPO_OMP = '/repo/.omp/skills'
const REPO_CLAUDE = '/repo/.claude/skills'
const LINKED_AGENTS = '/bots/b1/linked/skills'

function source(
  path: string,
  owner: SkillDiscoverySource['owner'],
  sourceKind: SkillDiscoverySource['sourceKind'] = 'home'
): SkillDiscoverySource {
  return { id: path, label: path, path, sourceKind, providers: [], owner, exists: true }
}

const result = {
  sources: [
    source(AGENTS_HOME, null),
    source(CLAUDE_HOME, 'claude'),
    source(KIRO_HOME, 'kiro'),
    source(OMP_HOME, 'omp'),
    source(HERMES_HOME, 'hermes'),
    source(REPO_OMP, 'omp', 'repo'),
    source(REPO_CLAUDE, 'claude', 'repo'),
    source(LINKED_AGENTS, null, 'repo')
  ]
}

function skill(
  rootPaths: string[],
  sourceKind: SkillDiscoverySource['sourceKind'] = 'home'
): DiscoveredSkill {
  return {
    id: rootPaths.join(','),
    name: 'demo-save',
    description: null,
    providers: ['agent-skills'],
    sourceKind,
    sourceLabel: 'test',
    rootPath: rootPaths[0],
    rootPaths,
    directoryPath: `${rootPaths[0]}/demo-save`,
    skillFilePath: `${rootPaths[0]}/demo-save/SKILL.md`,
    installed: true,
    updatedAt: null
  }
}

describe('isNativeChatSkillForAgent', () => {
  it('hides shared .agents/skills from Claude and Kiro unless linked into their own root', () => {
    expect(isNativeChatSkillForAgent('claude', skill([AGENTS_HOME]), result)).toBe(false)
    expect(isNativeChatSkillForAgent('claude', skill([AGENTS_HOME, CLAUDE_HOME]), result)).toBe(
      true
    )
    expect(isNativeChatSkillForAgent('kiro', skill([AGENTS_HOME]), result)).toBe(false)
    expect(isNativeChatSkillForAgent('kiro', skill([AGENTS_HOME, KIRO_HOME]), result)).toBe(true)
    expect(isNativeChatSkillForAgent('kiro', skill([KIRO_HOME]), result)).toBe(true)
  })

  it('offers shared .agents/skills to DSH, whose harness expands a /name from the prompt text', () => {
    expect(isNativeChatSkillForAgent('dsh', skill([AGENTS_HOME]), result)).toBe(true)
  })

  it('exposes OMP own, shared, and borrowed project skills without home-only foreign roots', () => {
    expect(isNativeChatSkillForAgent('omp', skill([OMP_HOME]), result)).toBe(true)
    expect(isNativeChatSkillForAgent('omp', skill([REPO_OMP], 'repo'), result)).toBe(true)
    expect(isNativeChatSkillForAgent('omp', skill([AGENTS_HOME]), result)).toBe(true)
    expect(isNativeChatSkillForAgent('omp', skill([REPO_CLAUDE], 'repo'), result)).toBe(true)
    expect(isNativeChatSkillForAgent('omp', skill([CLAUDE_HOME]), result)).toBe(false)
    expect(nativeChatSessionSkills('omp', [{ name: 'compact', kind: 'command' }])).toEqual([])
  })

  it('exposes Hermes home skills while hiding unlinked shared/bot roots and keeping scans live', () => {
    expect(isNativeChatSkillForAgent('hermes', skill([HERMES_HOME]), result)).toBe(true)
    expect(isNativeChatSkillForAgent('hermes', skill([AGENTS_HOME, HERMES_HOME]), result)).toBe(
      true
    )
    expect(isNativeChatSkillForAgent('hermes', skill([AGENTS_HOME]), result)).toBe(false)
    expect(isNativeChatSkillForAgent('hermes', skill([LINKED_AGENTS], 'repo'), result)).toBe(false)
    expect(nativeChatSessionSkills('hermes', [{ name: 'help', kind: 'command' }])).toBeUndefined()
  })
})
