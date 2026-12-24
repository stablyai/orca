import { describe, expect, it } from 'vitest'
import type { Project } from '../project-types'
import {
  mergePreviousProjectMetadata,
  mergeProjectCompatibilityProject,
  mergeUpdatedProjectCompatibilityProject
} from './project-compatibility-merge'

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

  it('keeps an explicit empty-string clear tombstone across updates and stale host refreshes', () => {
    const stale = makeProject({ config: { agentCwd: 'repo-b' }, configUpdatedAt: 10 })
    const clearedReply = makeProject({ config: { agentCwd: '' }, configUpdatedAt: 20 })

    const updated = mergeUpdatedProjectCompatibilityProject(
      stale,
      clearedReply,
      { config: { agentCwd: '' } },
      new Map()
    )
    expect(updated.config).toEqual({ agentCwd: '' })

    expect(mergeProjectCompatibilityProject(updated, stale).config).toEqual({ agentCwd: '' })
    expect(mergeProjectCompatibilityProject(stale, updated).config).toEqual({ agentCwd: '' })
    expect(mergePreviousProjectMetadata(updated, stale, new Map(), 'ssh:host-1').config).toEqual({
      agentCwd: ''
    })

    const reset = makeProject({ config: { agentCwd: 'repo-c' }, configUpdatedAt: 30 })
    expect(mergeProjectCompatibilityProject(updated, reset).config).toEqual({ agentCwd: 'repo-c' })
  })

  it('preserves agentCwd clear tombstone alongside sibling config fields and ignores missing metadata', () => {
    const base = makeProject({
      config: { agentCwd: 'repo-b', envVars: { KEEP: '1' } },
      configUpdatedAt: 10
    })
    const clearedReply = makeProject({
      config: { agentCwd: '', envVars: { KEEP: '1' } },
      configUpdatedAt: 20
    })
    const updated = mergeUpdatedProjectCompatibilityProject(
      base,
      clearedReply,
      { config: { agentCwd: '', envVars: { KEEP: '1' } } },
      new Map()
    )
    expect(updated.config).toEqual({ agentCwd: '', envVars: { KEEP: '1' } })

    const unrelatedNewer = makeProject({
      config: { envVars: { KEEP: '2' } },
      configUpdatedAt: 30
    })
    expect(mergeProjectCompatibilityProject(base, unrelatedNewer).config).toEqual({
      agentCwd: 'repo-b',
      envVars: { KEEP: '2' }
    })
    expect(mergeProjectCompatibilityProject(updated, unrelatedNewer).config).toEqual({
      agentCwd: '',
      envVars: { KEEP: '2' }
    })
  })
})
