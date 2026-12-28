import { describe, expect, it } from 'vitest'
import { parseHostPluginManifest } from '../manifest/plugin-manifest'

// The manifest `stablyai.orca-workflow-skills` ships in the official marketplace.
const workflowSkills = {
  manifestVersion: 1,
  id: 'orca-workflow-skills',
  publisher: 'stablyai',
  name: 'Orca Workflow Skills',
  version: '1.0.0',
  description: 'Practical skills for planning, reviewing, and handing off repository work.',
  repository: 'https://github.com/stablyai/orca-workflow-skills',
  engines: { orca: '>=1.4.0' },
  pluginApi: 1,
  contributes: {
    skills: [{ path: 'skills', providers: ['codex', 'claude', 'agent-skills'] }]
  },
  capabilities: []
}

const withSkills = (skills: unknown[]) => ({
  ...workflowSkills,
  contributes: { skills }
})

describe('contributes.skills manifest shape', () => {
  it('reads the official workflow skills pack as published', () => {
    expect(parseHostPluginManifest(workflowSkills).ok).toBe(true)
  })

  it('refuses paths that leave the plugin, unknown agents and repeated paths', () => {
    for (const skills of [
      [{ path: '../skills' }],
      [{ path: '/etc/skills' }],
      [{ path: 'skills', providers: ['not-an-agent'] }],
      [{ path: 'skills' }, { path: 'skills' }]
    ]) {
      expect(parseHostPluginManifest(withSkills(skills)).ok, JSON.stringify(skills)).toBe(false)
    }
  })
})
