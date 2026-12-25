import { describe, expect, it } from 'vitest'
import {
  getTaskEligibleRepos,
  getTaskIneligibleFolderRepos,
  getTaskProjectPickerGroups,
  type TaskRepo
} from './task-repo-selection'

describe('getTaskIneligibleFolderRepos', () => {
  it('returns folder projects omitted from eligible task repos without duplicating linked Git projects', () => {
    const githubRepo: TaskRepo = {
      id: 'git-gh',
      kind: 'git',
      gitRemoteIdentity: {
        canonicalKey: 'github.com/acme/service-a',
        remoteName: 'origin',
        remoteUrl: 'https://github.com/acme/service-a.git'
      }
    }
    const localGitNoRemote: TaskRepo = {
      id: 'git-local-only',
      kind: 'git',
      gitRemoteIdentity: null
    }
    const polyrepoFolder: TaskRepo = {
      id: 'folder-polyrepo',
      kind: 'folder',
      gitRemoteIdentity: null
    }
    const linkedGitOnRemoteHost: TaskRepo = {
      id: 'git-linked-remote',
      kind: 'git',
      linkedFolderProjectId: 'repo:shared-project',
      executionHostId: 'ssh:devbox',
      gitRemoteIdentity: {
        canonicalKey: 'github.com/acme/shared',
        remoteName: 'origin',
        remoteUrl: 'https://github.com/acme/shared.git'
      }
    }
    const linkedFolderOnLocalHost: TaskRepo = {
      id: 'folder-linked-local',
      kind: 'folder',
      linkedFolderProjectId: 'repo:shared-project',
      executionHostId: 'local',
      gitRemoteIdentity: null
    }
    const repos = [
      githubRepo,
      localGitNoRemote,
      polyrepoFolder,
      linkedGitOnRemoteHost,
      linkedFolderOnLocalHost
    ]

    expect(getTaskEligibleRepos(repos).map((repo) => repo.id)).toEqual([
      'git-gh',
      'git-linked-remote'
    ])
    expect(getTaskIneligibleFolderRepos(repos).map((repo) => repo.id)).toEqual(['folder-polyrepo'])
  })

  it('groups multi-host folder-only twins into a single picker entry', () => {
    const localFolder: TaskRepo = {
      id: 'folder-local',
      kind: 'folder',
      linkedFolderProjectId: 'repo:polyrepo',
      executionHostId: 'local',
      addedAt: 200
    }
    const remoteFolder: TaskRepo = {
      id: 'folder-ssh',
      kind: 'folder',
      linkedFolderProjectId: 'repo:polyrepo',
      executionHostId: 'ssh:devbox',
      addedAt: 100
    }

    const groups = getTaskProjectPickerGroups(
      getTaskIneligibleFolderRepos([remoteFolder, localFolder])
    )
    expect(groups.map((group) => ({ key: group.projectKey, repoId: group.repo.id }))).toEqual([
      { key: 'repo:polyrepo', repoId: 'folder-local' }
    ])
  })
})
