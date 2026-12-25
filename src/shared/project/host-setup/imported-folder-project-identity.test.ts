import { expect, it } from 'vitest'
import { deriveGitRemoteIdentity } from '../../git/remotes/git-remote-identity'
import { githubAvatarIcon, sanitizeRepoIcon } from '../../repository/appearance/repo-icon'
import type { Repo } from '../../repository/repo-types'
import { getProjectIdentityKey } from './project-host-setup-projection'
import { resolveImportedFolderProjectLink } from './imported-folder-project-identity'

const provider = { provider: 'github' as const, owner: 'example-org', repo: 'sample' }
const projectId = 'github:example-org/sample'

type ImportedFolder = Pick<Repo, 'id' | 'upstream' | 'repoIcon' | 'gitRemoteIdentity'>

function folderWithRemote(name: string, url: string): ImportedFolder {
  return {
    id: 'folder',
    upstream: null,
    gitRemoteIdentity: deriveGitRemoteIdentity(`${name}\t${url} (fetch)\n`)
  }
}

const plain = folderWithRemote('origin', 'git@github.com:example-org/sample.git')

it('never records a non-fork whose origin names the project as a fork of itself', () => {
  const staleAvatar = {
    ...plain,
    repoIcon: githubAvatarIcon({ owner: 'old-org', repo: 'sample' })
  }

  for (const folder of [plain, staleAvatar]) {
    const link = resolveImportedFolderProjectLink(folder, projectId, provider)
    // The stored row has no remote yet, so the link itself must carry it.
    const linked = { ...folder, gitRemoteIdentity: undefined, ...link }
    expect(linked.upstream).toBeNull()
    expect(getProjectIdentityKey(linked)).toBe(projectId)
  }
})

it('keeps a fork on the selected project after its parent remote is recorded', () => {
  const fork = { ...plain, upstream: { owner: 'parent-org', repo: 'sample' } }
  const link = resolveImportedFolderProjectLink(fork, projectId, provider)

  expect(link).toEqual({ upstream: { owner: 'example-org', repo: 'sample' } })
  const parentRemote = folderWithRemote('upstream', 'https://github.com/parent-org/sample.git')
  expect(
    getProjectIdentityKey({
      ...fork,
      ...link,
      repoIcon: githubAvatarIcon({ owner: 'parent-org', repo: 'sample' }),
      gitRemoteIdentity: parentRemote.gitRemoteIdentity
    })
  ).toBe(projectId)
})

it('links a slug longer than the stored avatar label to the selected project', () => {
  const owner = 'o'.repeat(35)
  const repo = 'r'.repeat(60)
  const longProjectId = `github:${owner}/${repo}`
  const folder = {
    ...folderWithRemote('origin', `https://github.com/${owner}/${repo}.git`),
    repoIcon: sanitizeRepoIcon(githubAvatarIcon({ owner, repo }))
  }
  const linked = {
    ...folder,
    ...resolveImportedFolderProjectLink(folder, longProjectId, {
      provider: 'github',
      owner,
      repo
    })
  }

  expect(getProjectIdentityKey({ ...linked, repoIcon: sanitizeRepoIcon(linked.repoIcon) })).toBe(
    longProjectId
  )
})

it('keeps the upstream stamp when origin does not name the project or the parent is unknown', () => {
  for (const folder of [
    folderWithRemote('upstream', 'https://github.com/example-org/sample.git'),
    folderWithRemote('origin', 'git@github-work:example-org/sample.git'),
    { ...plain, gitRemoteIdentity: undefined },
    { ...plain, upstream: undefined }
  ]) {
    expect(resolveImportedFolderProjectLink(folder, projectId, provider)).toEqual({
      upstream: { owner: 'example-org', repo: 'sample' }
    })
  }
})
