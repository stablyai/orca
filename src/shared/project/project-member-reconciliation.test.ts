import { describe, expect, it } from 'vitest'
import type { Repo } from '../repository/repo-types'
import {
  createProjectMemberIndex,
  filterNewScannedRepoEntries,
  findHostRepoByPath
} from './project-member-reconciliation'
import type { ProjectMember } from './project-types'

const makeRepo = (overrides: Partial<Repo> & Pick<Repo, 'id' | 'path' | 'displayName'>): Repo => ({
  badgeColor: '#000',
  addedAt: 0,
  ...overrides
})

describe('createProjectMemberIndex', () => {
  it('matches Windows forward-slash, backslash, drive-case, and trailing-slash variants', () => {
    const members: ProjectMember[] = [
      {
        id: 'member_web',
        displayName: 'web',
        kind: 'git',
        sourcePath: 'C:/work/suite/web',
        sourceHostId: 'local'
      }
    ]
    const index = createProjectMemberIndex({
      members,
      repoById: new Map(),
      hostId: 'local'
    })

    expect(index.hasPath('C:\\work\\suite\\web')).toBe(true)
    expect(index.hasPath('c:\\work\\suite\\web\\')).toBe(true)
    expect(index.hasPath('C:\\work\\suite\\api')).toBe(false)
  })

  it('resolves paths for members linked only by repoId without sourcePath', () => {
    const apiRepo = makeRepo({
      id: 'repo-api',
      path: 'C:/work/suite/api',
      displayName: 'api'
    })
    const members: ProjectMember[] = [
      {
        id: 'member_repo-api',
        displayName: 'api',
        kind: 'git',
        repoId: 'repo-api'
      }
    ]
    const index = createProjectMemberIndex({
      members,
      repoById: new Map([[apiRepo.id, apiRepo]]),
      hostId: 'local'
    })

    expect(index.hasCandidate({ path: 'C:\\work\\suite\\api' })).toBe(true)
    expect(index.hasCandidate({ repoId: 'repo-api' })).toBe(true)
    expect(index.hasCandidate({ repoId: 'repo-api', path: 'C:/different-alias' })).toBe(true)
  })

  it('tracks newly recorded candidates within the same batch and keeps POSIX paths host-scoped', () => {
    const remoteRepo = makeRepo({
      id: 'repo-remote',
      path: '/work/suite/api',
      displayName: 'api',
      executionHostId: 'ssh:box'
    })
    const index = createProjectMemberIndex({
      members: [
        {
          id: 'member_remote',
          displayName: 'api',
          kind: 'git',
          repoId: 'repo-remote'
        }
      ],
      repoById: new Map([[remoteRepo.id, remoteRepo]]),
      hostId: 'local'
    })

    expect(index.hasPath('/work/suite/api')).toBe(false)
    expect(index.hasRepo('repo-remote')).toBe(true)

    index.record({ path: 'C:/work/suite/new-lib' })
    expect(index.hasPath('C:\\work\\suite\\new-lib')).toBe(true)
  })
})

describe('findHostRepoByPath', () => {
  it('matches host repos across Windows path spelling variants while respecting hostId', () => {
    const localRepo = makeRepo({
      id: 'repo-local',
      path: 'C:/work/suite/api',
      displayName: 'api'
    })
    const sshRepo = makeRepo({
      id: 'repo-ssh',
      path: '/work/suite/api',
      displayName: 'api',
      executionHostId: 'ssh:box'
    })

    expect(
      findHostRepoByPath({
        repos: [localRepo, sshRepo],
        hostId: 'local',
        targetPath: 'c:\\work\\suite\\api\\'
      })?.id
    ).toBe('repo-local')

    expect(
      findHostRepoByPath({
        repos: [localRepo, sshRepo],
        hostId: 'local',
        targetPath: '/work/suite/api'
      })
    ).toBeUndefined()
  })
})

describe('filterNewScannedRepoEntries', () => {
  it('excludes already-linked sourcePath/repoId members and intra-scan path duplicates', () => {
    const anchorRepo = makeRepo({
      id: 'repo-suite',
      path: 'C:/work/suite',
      displayName: 'suite',
      kind: 'folder'
    })
    const linkedApiRepo = makeRepo({
      id: 'repo-api',
      path: 'C:/work/suite/api',
      displayName: 'api'
    })
    const repos = [anchorRepo, linkedApiRepo]
    const repoById = new Map(repos.map((repo) => [repo.id, repo]))
    const members: ProjectMember[] = [
      {
        id: 'member_repo-suite',
        displayName: 'suite',
        kind: 'folder',
        repoId: 'repo-suite',
        sourcePath: 'C:/work/suite'
      },
      {
        id: 'member_web',
        displayName: 'web',
        kind: 'git',
        sourcePath: 'C:/work/suite/web'
      },
      {
        id: 'member_repo-api',
        displayName: 'api',
        kind: 'git',
        repoId: 'repo-api'
      }
    ]

    const additions = filterNewScannedRepoEntries({
      entries: [
        { path: 'C:\\work\\suite\\web', displayName: 'web' },
        { path: 'c:\\work\\suite\\api\\', displayName: 'api' },
        { path: 'C:\\work\\suite\\docs', displayName: 'docs' },
        { path: 'C:/work/suite/docs', displayName: 'docs' }
      ],
      members,
      repos,
      repoById,
      hostId: 'local'
    })

    expect(additions.map(({ entry }) => entry.path)).toEqual(['C:\\work\\suite\\docs'])
  })
})
