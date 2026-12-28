import { describe, expect, it } from 'vitest'
import type { Project } from '../project-types'
import { mergeProjectCompatibilityProject } from './project-compatibility-merge'
import { applyProjectRecordUpdates } from '../../../main/persistence/tracking-repos/project-record-mutations'

function host(fields: Partial<Project>): Project {
  return {
    id: 'github:acme/thesis',
    displayName: 'thesis',
    badgeColor: '#000',
    sourceRepoIds: [],
    createdAt: 1,
    updatedAt: 1,
    ...fields
  }
}

function mergeInOrder(hosts: Project[]): Project {
  return hosts.reduce((merged, next) => mergeProjectCompatibilityProject(merged, next))
}

describe('project tag merge provenance', () => {
  const hostA = host({ tags: ['research'], configUpdatedAt: 10 })
  const hostB = host({ configUpdatedAt: 30 })
  const hostC = host({ tags: [], configUpdatedAt: 20 })

  it('keeps a newer clear when a host omitting tags is merged in between', () => {
    expect(mergeInOrder([hostA, hostB, hostC]).tags).toEqual([])
    expect(mergeInOrder([hostA, hostC, hostB]).tags).toEqual([])
    expect(mergeInOrder([hostB, hostA, hostC]).tags).toEqual([])
    expect(mergeInOrder([hostC, hostB, hostA]).tags).toEqual([])
  })

  it('does not pin provenance from a host that omits tags', () => {
    const merged = mergeProjectCompatibilityProject(hostA, hostB)
    expect(merged.tags).toEqual(['research'])
    expect(merged.tagsUpdatedAt).toBe(10)
    expect(merged.configUpdatedAt).toBe(30)
  })

  it('does not let an unrelated portable edit resurrect tags over a newer clear', () => {
    const cleared = host({ tags: [], tagsUpdatedAt: 20, configUpdatedAt: 20 })
    const staleTagsEditedElsewhere = host({
      tags: ['research'],
      tagsUpdatedAt: 10,
      shortCode: 'NEW',
      configUpdatedAt: 30
    })
    expect(mergeInOrder([cleared, staleTagsEditedElsewhere]).tags).toEqual([])
    expect(mergeInOrder([staleTagsEditedElsewhere, cleared]).tags).toEqual([])
  })

  it('still applies a genuinely newer tag edit', () => {
    const cleared = host({ tags: [], tagsUpdatedAt: 20, configUpdatedAt: 20 })
    const retagged = host({ tags: ['later'], tagsUpdatedAt: 40, configUpdatedAt: 40 })
    expect(mergeInOrder([cleared, retagged]).tags).toEqual(['later'])
    expect(mergeInOrder([retagged, cleared]).tags).toEqual(['later'])
  })
})

describe('project tag provenance on write', () => {
  it('stamps tag edits and freezes legacy tag provenance before unrelated edits', () => {
    const project = host({ tags: ['research'], configUpdatedAt: 10 })
    applyProjectRecordUpdates(project, { shortCode: 'abc' }, () => {}, 30)
    expect(project.configUpdatedAt).toBe(30)
    expect(project.tagsUpdatedAt).toBe(10)

    applyProjectRecordUpdates(project, { tags: [] }, () => {}, 40)
    expect(project.tags).toEqual([])
    expect(project.tagsUpdatedAt).toBe(40)
  })

  it('leaves config provenance alone on a tags-only edit', () => {
    const stale = host({ shortCode: 'OLD', tags: ['research'], configUpdatedAt: 10 })
    const newer = host({ shortCode: 'NEW', configUpdatedAt: 20 })
    applyProjectRecordUpdates(stale, { tags: ['later'] }, () => {}, 30)
    expect(stale.configUpdatedAt).toBe(10)
    expect(stale.tagsUpdatedAt).toBe(30)

    for (const hosts of [
      [stale, newer],
      [newer, stale]
    ]) {
      const merged = mergeInOrder(hosts)
      expect(merged.shortCode).toBe('NEW')
      expect(merged.tags).toEqual(['later'])
    }
  })

  it('advances both timestamps when tags and config change together', () => {
    const project = host({ tags: ['research'], tagsUpdatedAt: 50, configUpdatedAt: 10 })
    applyProjectRecordUpdates(project, { tags: [], shortCode: 'abc' }, () => {}, 30)
    expect(project.configUpdatedAt).toBe(30)
    expect(project.tagsUpdatedAt).toBe(51)
  })

  it('drops tags containing control characters on persistence', () => {
    const project = host({})
    applyProjectRecordUpdates(project, { tags: ['student\tsupervision', 'research'] }, () => {}, 5)
    expect(project.tags).toEqual(['research'])
  })
})
