import { describe, expect, it } from 'vitest'
import type { Project, ProjectHostSetup } from '../project-types'
import type { Repo } from '../../repository/repo-types'
import { resolveProjectHostSetupProjection } from './project-host-setup-hydration'
import {
  isProjectIdentityEndpointAlias,
  projectHostSetupProjectionFromRepos
} from './project-host-setup-projection'

describe('GHES legacy project setup hydration', () => {
  it('recognizes equivalent avatar and remote-only rows only at the same verified endpoint', () => {
    const avatarRepo: Repo = {
      id: 'avatar',
      path: '/a',
      displayName: 'repo',
      badgeColor: '#111',
      addedAt: 1,
      repoIcon: {
        type: 'image',
        source: 'github',
        label: 'owner/repo',
        src: 'https://ghe.example:8080/avatar'
      },
      gitRemoteIdentity: {
        canonicalKey: 'ghe.example/owner/repo',
        remoteName: 'origin',
        remoteUrl: 'https://ghe.example:8080/owner/repo.git'
      }
    }
    const remoteRepo: Repo = {
      id: 'remote',
      path: '/b',
      displayName: 'repo',
      badgeColor: '#111',
      addedAt: 1,
      gitRemoteIdentity: {
        canonicalKey: 'ghe.example/owner/repo',
        remoteName: 'origin',
        remoteUrl: 'https://ghe.example:8080/owner/repo.git'
      }
    }
    const otherEndpoint = {
      ...remoteRepo,
      gitRemoteIdentity: {
        ...remoteRepo.gitRemoteIdentity!,
        remoteUrl: 'https://ghe.example:8443/owner/repo.git'
      }
    }
    const avatarProjectId = 'github:ghe.example:8080/owner/repo'

    expect(
      projectHostSetupProjectionFromRepos([avatarRepo, remoteRepo]).setups.map(
        (setup) => setup.projectId
      )
    ).toEqual([avatarProjectId, 'github:ghe.example/owner/repo'])
    expect(isProjectIdentityEndpointAlias(avatarProjectId, remoteRepo)).toBe(true)
    expect(isProjectIdentityEndpointAlias(avatarProjectId, otherEndpoint)).toBe(false)
    const savedAvatarProject: Project = {
      id: avatarProjectId,
      displayName: 'repo',
      badgeColor: '#111',
      sourceRepoIds: [avatarRepo.id],
      createdAt: 1,
      updatedAt: 1
    }
    const savedAvatarSetup: ProjectHostSetup = {
      id: 'avatar-setup',
      projectId: avatarProjectId,
      hostId: 'local',
      repoId: avatarRepo.id,
      path: avatarRepo.path,
      displayName: 'repo',
      setupState: 'ready',
      setupMethod: 'legacy-repo',
      createdAt: 1,
      updatedAt: 1
    }
    const unique = resolveProjectHostSetupProjection(
      [avatarRepo, remoteRepo],
      [savedAvatarProject],
      [savedAvatarSetup]
    )
    expect(unique.setups.map((setup) => setup.projectId)).toEqual([
      avatarProjectId,
      avatarProjectId
    ])

    const otherPortSaved: ProjectHostSetup = {
      ...savedAvatarSetup,
      id: 'other-port',
      projectId: 'github:ghe.example:8443/owner/repo',
      repoId: remoteRepo.id
    }
    const ambiguous = resolveProjectHostSetupProjection(
      [avatarRepo, otherEndpoint],
      [savedAvatarProject],
      [savedAvatarSetup, otherPortSaved]
    )
    expect(ambiguous.setups.map((setup) => setup.projectId)).toEqual([
      avatarProjectId,
      'github:ghe.example:8443/owner/repo'
    ])
  })

  it('preserves a saved port-bearing project and setup ID across repeated reload projection', () => {
    const repo: Repo = {
      id: 'repo-1',
      path: '/work/repo',
      displayName: 'repo',
      badgeColor: '#111',
      addedAt: 1,
      gitRemoteIdentity: {
        canonicalKey: 'ghe.example/owner/repo',
        remoteName: 'origin',
        remoteUrl: 'https://ghe.example:8080/owner/repo.git'
      }
    }
    const savedProject: Project = {
      id: 'github:ghe.example:8080/owner/repo',
      displayName: 'repo',
      badgeColor: '#111',
      sourceRepoIds: [repo.id],
      createdAt: 1,
      updatedAt: 1
    }
    const savedSetup: ProjectHostSetup = {
      id: 'setup-1',
      projectId: savedProject.id,
      hostId: 'local',
      repoId: repo.id,
      path: repo.path,
      displayName: 'repo',
      setupState: 'ready',
      setupMethod: 'legacy-repo',
      createdAt: 1,
      updatedAt: 1
    }

    const first = resolveProjectHostSetupProjection([repo], [savedProject], [savedSetup])
    const second = resolveProjectHostSetupProjection([repo], first.projects, first.setups)

    expect(first.setups[0]).toMatchObject({ id: savedSetup.id, projectId: savedProject.id })
    expect(second.setups[0]).toMatchObject({ id: savedSetup.id, projectId: savedProject.id })
    expect(second.projects.map((project) => project.id)).toContain(savedProject.id)
  })
})
