import { expect, it } from 'vitest'
import type { Repo } from '../../repository/repo-types'
import { resolveProjectHostSetupProjection } from './project-host-setup-hydration'
import { resolveExplicitFolderLink } from './imported-folder-project-identity'
import { projectHostSetupProjectionFromRepos } from './project-host-setup-projection'

it('rebuilds an explicit folder link across hosts without merging unrelated folders or changing registration IDs', () => {
  const source: Repo = {
    id: 'windows',
    linkedFolderProjectId: 'repo:windows',
    path: 'C:\\docs',
    displayName: 'docs',
    kind: 'folder',
    badgeColor: '#000000',
    addedAt: 1
  }
  const destination: Repo = {
    ...source,
    id: 'ubuntu',
    linkedFolderProjectId: undefined,
    executionHostId: 'runtime:wsl',
    path: '/home/me/docs'
  }
  const args = {
    projectId: 'repo:windows',
    hostId: 'runtime:wsl',
    path: destination.path,
    kind: 'folder'
  } as const
  const linked = {
    ...destination,
    linkedFolderProjectId: resolveExplicitFolderLink(destination, args, undefined)
  }
  const restored: Repo = JSON.parse(JSON.stringify(linked))
  const unrelated = { ...destination, id: 'other', executionHostId: 'runtime:other' as const }
  const { projects, setups } = projectHostSetupProjectionFromRepos([source, restored, unrelated])
  expect(projects.map((project) => project.sourceRepoIds)).toEqual([
    ['windows', 'ubuntu'],
    ['other']
  ])
  expect(setups.map((setup) => [setup.projectId, setup.hostId, setup.repoId, setup.path])).toEqual([
    ['repo:windows', 'local', 'windows', 'C:\\docs'],
    ['repo:windows', 'runtime:wsl', 'ubuntu', '/home/me/docs'],
    ['repo:other', 'runtime:other', 'other', '/home/me/docs']
  ])
  expect(() =>
    resolveExplicitFolderLink(restored, { ...args, projectId: 'repo:other' }, undefined)
  ).toThrow()
  expect(() =>
    resolveExplicitFolderLink({ ...destination, kind: 'git' }, args, undefined)
  ).toThrow()
})

it('repairs a stale linked setup without overwriting a same-ID Git checkout on another host', () => {
  const local: Repo = {
    id: 'twin',
    path: '/docs',
    displayName: 'docs',
    kind: 'git',
    upstream: { owner: 'org', repo: 'docs' },
    addedAt: 1,
    badgeColor: '#000000'
  }
  const paired: Repo = {
    ...local,
    executionHostId: 'runtime:wsl',
    linkedFolderProjectId: 'repo:twin'
  }
  const stale = projectHostSetupProjectionFromRepos([
    local,
    { ...paired, linkedFolderProjectId: undefined }
  ])
  const hydrated = resolveProjectHostSetupProjection([local, paired], stale.projects, stale.setups)
  expect(hydrated.setups.map((s) => [s.hostId, s.projectId])).toEqual([
    ['local', 'github:org/docs'],
    ['runtime:wsl', 'repo:twin']
  ])
})

it('reconciles both project memberships when one host moves out of a stale group', () => {
  const source: Repo = {
    id: 'source',
    kind: 'folder',
    path: '/docs',
    displayName: 'docs',
    badgeColor: '#000000',
    addedAt: 1
  }
  const other: Repo = {
    ...source,
    id: 'other',
    kind: 'git',
    upstream: { owner: 'org', repo: 'docs' }
  }
  const stale: Repo = { ...other, id: 'copy', executionHostId: 'runtime:paired' }
  const previous = projectHostSetupProjectionFromRepos([source, other, stale])
  const linked: Repo = { ...stale, linkedFolderProjectId: 'repo:source' }
  const result = resolveProjectHostSetupProjection(
    [source, other, linked],
    previous.projects,
    previous.setups
  )
  expect(result.projects.map((project) => [project.id, project.sourceRepoIds])).toEqual([
    ['repo:source', ['source', 'copy']],
    ['github:org/docs', ['other']]
  ])
})

it('keeps an authoritative source when filling in another missing setup', () => {
  const source: Repo = {
    id: 'source',
    kind: 'git',
    path: '/docs',
    displayName: 'docs',
    badgeColor: '#000000',
    addedAt: 1,
    upstream: { owner: 'org', repo: 'docs' }
  }
  const paired: Repo = { ...source, id: 'copy', executionHostId: 'runtime:paired' }
  const previous = projectHostSetupProjectionFromRepos([source, paired])
  const result = resolveProjectHostSetupProjection(
    [source, { ...paired, upstream: undefined }, { ...source, id: 'new', path: '/new' }],
    previous.projects,
    previous.setups
  )
  expect(
    result.projects.find((project) => project.id === 'github:org/docs')?.sourceRepoIds
  ).toEqual(['source', 'new', 'copy'])
})

it('ignores stale GitHub metadata once the primary remote moves to a non-GitHub host', () => {
  const stale: Repo = {
    id: 'mac-old',
    path: '/code/app',
    displayName: 'app',
    kind: 'git',
    badgeColor: '#000000',
    addedAt: 1,
    upstream: { owner: 'owner', repo: 'app' },
    repoIcon: {
      type: 'image',
      source: 'github',
      src: 'https://avatars.githubusercontent.com/owner/app',
      label: 'owner/app'
    },
    gitRemoteIdentity: {
      remoteName: 'origin',
      remoteUrl: 'git@gitlab.example.com:group/app.git',
      canonicalKey: 'gitlab.example.com/group/app'
    }
  }
  const fresh: Repo = {
    id: 'linux-new',
    path: '/home/me/app',
    displayName: 'app',
    kind: 'git',
    badgeColor: '#000000',
    addedAt: 1,
    gitRemoteIdentity: stale.gitRemoteIdentity
  }
  const { projects } = projectHostSetupProjectionFromRepos([stale, fresh])
  expect(projects.map((p) => p.id)).toEqual(['git:gitlab.example.com/group/app'])
  expect(projects.map((p) => p.sourceRepoIds)).toEqual([['mac-old', 'linux-new']])

  const githubRepo: Repo = {
    ...stale,
    gitRemoteIdentity: {
      remoteName: 'origin',
      remoteUrl: 'git@github.com:owner/app.git',
      canonicalKey: 'github.com/owner/app'
    }
  }
  const githubProjection = projectHostSetupProjectionFromRepos([githubRepo])
  expect(githubProjection.projects[0]?.id).toBe('github:owner/app')
})
