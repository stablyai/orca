import { expect, it } from 'vitest'
import { deriveGitRemoteIdentity } from '../../git/remotes/git-remote-identity'
import {
  githubAvatarIcon,
  pickedGitHubAvatar,
  sanitizeRepoIcon
} from '../../repository/appearance/repo-icon'
import type { Repo } from '../../repository/repo-types'
import { resolveImportedFolderProjectLink } from './imported-folder-project-identity'
import { getProjectIdentityKey } from './project-host-setup-projection'
import { getRepoForkParent } from './repo-fork-parent'

const provider = { provider: 'github' as const, owner: 'example-org', repo: 'sample' }
const projectId = 'github:example-org/sample'
const stamp = { upstream: { owner: 'example-org', repo: 'sample' } }

type ImportedFolder = Pick<Repo, 'id' | 'upstream' | 'repoIcon' | 'gitRemoteIdentity'>

function folderWithRemote(name: string, url: string): ImportedFolder {
  return {
    id: 'folder',
    upstream: null,
    gitRemoteIdentity: deriveGitRemoteIdentity(`${name}\t${url} (fetch)\n`)
  }
}

const plain = folderWithRemote('origin', 'git@github.com:example-org/sample.git')
const staleAvatar = {
  ...plain,
  repoIcon: githubAvatarIcon({ owner: 'parent-org', repo: 'sample' })
}
const parentRemote = folderWithRemote('upstream', 'https://github.com/parent-org/sample.git')

it('links a proven non-fork by its origin instead of as a fork of itself', () => {
  for (const folder of [plain, staleAvatar]) {
    const link = resolveImportedFolderProjectLink(folder, projectId, provider, true)
    // The stored row may have no remote yet, so the link itself must carry it.
    const linked = { ...folder, gitRemoteIdentity: undefined, ...link }
    expect(linked.upstream).toBeNull()
    expect(getProjectIdentityKey(linked)).toBe(projectId)
  }
})

it('keeps a picked avatar the user’s choice when linking replaces a stale one', () => {
  const saved = sanitizeRepoIcon(pickedGitHubAvatar(staleAvatar.repoIcon))
  const link = resolveImportedFolderProjectLink(
    { ...staleAvatar, repoIcon: saved },
    projectId,
    provider,
    true
  )
  expect(link.repoIcon).toMatchObject({ label: 'example-org/sample', picked: true })
})

it('keeps an unproven folder on the selected project after its parent remote is recorded', () => {
  for (const folder of [plain, staleAvatar]) {
    const link = resolveImportedFolderProjectLink(folder, projectId, provider, false)
    expect(link).toEqual(stamp)
    const { gitRemoteIdentity } = parentRemote
    expect(getProjectIdentityKey({ ...folder, ...link, gitRemoteIdentity })).toBe(projectId)
  }
})

it('keeps a slug longer than the stored avatar label on its project once the avatar is saved', () => {
  const slug = { owner: 'o'.repeat(35), repo: 'r'.repeat(60) }
  const longProjectId = `github:${slug.owner}/${slug.repo}`
  const folder = folderWithRemote('origin', `https://github.com/${slug.owner}/${slug.repo}.git`)
  const repoIcon = sanitizeRepoIcon(githubAvatarIcon(slug))

  for (const row of [folder, { ...folder, repoIcon }]) {
    const link = resolveImportedFolderProjectLink(
      row,
      longProjectId,
      { provider: 'github', ...slug },
      true
    )
    expect(getProjectIdentityKey({ ...row, ...link, repoIcon })).toBe(longProjectId)
  }
})

it('ignores a saved parent only when it is the folder itself', () => {
  const alias = folderWithRemote('origin', 'git@github-work:Example-Org/sample.git')
  for (const folder of [plain, alias]) {
    expect(getRepoForkParent({ ...folder, ...stamp })).toBeNull()
  }

  const parent = { owner: 'parent-org', repo: 'sample' }
  for (const folder of [plain, parentRemote, { ...plain, gitRemoteIdentity: undefined }]) {
    expect(getRepoForkParent({ ...folder, upstream: parent })).toEqual(parent)
  }
})
