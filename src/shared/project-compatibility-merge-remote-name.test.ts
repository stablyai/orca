import { describe, expect, it } from 'vitest'
import type { Project } from './project/project-types'
import type { Repo } from './repository/repo-types'
import { mergePreviousProjectMetadata } from './project/catalog/project-compatibility-merge'

function repo(fields: Pick<Repo, 'id' | 'path'> & Partial<Repo>): Repo {
  return { displayName: 'x', badgeColor: '#888888', addedAt: 1, ...fields }
}

// Upstream names a project after its repo: the local checkout's name wins, else the refreshing host's.
const localRepo = repo({
  id: 'local-repo',
  path: '/Users/me/orca-sandbox-push-test',
  displayName: 'orca-sandbox-push-test'
})
const vmRepo = repo({
  id: 'vm-repo',
  path: '/vercel/sandbox/project',
  displayName: 'project',
  executionHostId: 'runtime:env-1'
})

function project(displayName: string, sourceRepoIds: string[]): Project {
  return {
    id: 'github:acme/orca-sandbox-push-test',
    displayName,
    sourceRepoIds,
    badgeColor: '#888888',
    createdAt: 1,
    updatedAt: 1
  }
}

const reposById = new Map<string, readonly Repo[]>([
  ['local-repo', [localRepo]],
  ['vm-repo', [vmRepo]]
])

describe('mergePreviousProjectMetadata project names', () => {
  it('a sandbox refresh does not rename a project this computer has to its checkout folder', () => {
    const merged = mergePreviousProjectMetadata(
      project('orca-sandbox-push-test', ['local-repo']),
      project('project', ['vm-repo']),
      reposById,
      'runtime:env-1'
    )
    expect(merged.displayName).toBe('orca-sandbox-push-test')
  })

  it('a local refresh still applies a rename', () => {
    const renamed = new Map<string, readonly Repo[]>([
      ['local-repo', [{ ...localRepo, displayName: 'Renamed' }]],
      ['vm-repo', [vmRepo]]
    ])
    const merged = mergePreviousProjectMetadata(
      project('orca-sandbox-push-test', ['local-repo']),
      project('Renamed', ['local-repo']),
      renamed,
      'local'
    )
    expect(merged.displayName).toBe('Renamed')
  })
})
