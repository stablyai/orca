import { describe, expect, it } from 'vitest'
import type { Project } from '../project-types'
import { mergeUpdatedProjectCompatibilityProject } from './project-compatibility-merge'

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 'repo:repo-a',
    displayName: 'repo-a',
    badgeColor: '#737373',
    kind: 'git',
    sourceRepoIds: ['repo-a'],
    createdAt: 1,
    updatedAt: 1,
    configUpdatedAt: 1,
    ...overrides
  }
}

describe('mergeUpdatedProjectCompatibilityProject agentCwd clearing', () => {
  it('clears agentCwd when an explicit empty config update removes the last key', () => {
    const base = makeProject({ config: { agentCwd: 'repo-b' }, configUpdatedAt: 10 })
    const updated = makeProject({ config: {}, configUpdatedAt: 20 })

    const merged = mergeUpdatedProjectCompatibilityProject(base, updated, { config: {} }, new Map())

    expect(merged.config).toBeUndefined()
  })

  it('clears agentCwd while preserving sibling config fields', () => {
    const base = makeProject({
      config: { agentCwd: 'repo-b', envVars: { KEEP: '1' } },
      configUpdatedAt: 10
    })
    const updated = makeProject({ config: { envVars: { KEEP: '1' } }, configUpdatedAt: 20 })

    const merged = mergeUpdatedProjectCompatibilityProject(
      base,
      updated,
      { config: { envVars: { KEEP: '1' } } },
      new Map()
    )

    expect(merged.config).toEqual({ envVars: { KEEP: '1' } })
  })

  it('preserves agentCwd on updates that do not touch config', () => {
    const base = makeProject({ config: { agentCwd: 'repo-b' }, configUpdatedAt: 10 })
    const updated = makeProject({ displayName: 'repo-a-renamed', configUpdatedAt: 10 })

    const merged = mergeUpdatedProjectCompatibilityProject(
      base,
      updated,
      { displayName: 'repo-a-renamed' },
      new Map()
    )

    expect(merged.config).toEqual({ agentCwd: 'repo-b' })
  })
})
