import { expect, it } from 'vitest'
import { deriveGitRemoteIdentity } from '../../git/remotes/git-remote-identity'
import {
  githubAvatarIcon,
  isRenderableGitHubAvatarIcon,
  sanitizeRepoIcon
} from '../../repository/appearance/repo-icon'
import {
  repoMarkKey,
  resolveRepoMarkAppearances
} from '../../repository/appearance/repo-mark-appearance'
import type { Repo } from '../../repository/repo-types'
import { resolveImportedFolderProjectLink } from './imported-folder-project-identity'
import { getProjectIdentityKey, getProjectProviderIdentity } from './project-host-setup-projection'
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

it('derives the same GitHub project identity for ssh+git:// remotes', () => {
  expect(
    getProjectProviderIdentity({
      upstream: null,
      gitRemoteIdentity: {
        canonicalKey: '',
        remoteName: 'origin',
        remoteUrl: 'ssh+git://git@github.com/example-org/sample.git'
      }
    })
  ).toEqual(provider)
})

it('allows only github.com and pre-inlined data URLs as renderable GitHub avatars', () => {
  const image = (src: string, source: 'github' | 'favicon' = 'github') => ({
    type: 'image',
    src,
    source
  })
  expect(isRenderableGitHubAvatarIcon(githubAvatarIcon({ owner: 'octocat', repo: 'hello' }))).toBe(
    true
  )
  expect(isRenderableGitHubAvatarIcon(image('https://github.com:443/octocat.png?size=64'))).toBe(
    true
  )
  expect(isRenderableGitHubAvatarIcon(image('data:image/png;base64,abc'))).toBe(true)
  expect(
    isRenderableGitHubAvatarIcon(
      image('https://www.google.com/s2/favicons?domain=example.com&sz=64', 'favicon')
    )
  ).toBe(true)
  expect(
    isRenderableGitHubAvatarIcon(
      githubAvatarIcon({ owner: 'acme', repo: 'app', host: 'ghe.corp.example' })
    )
  ).toBe(false)
  expect(
    isRenderableGitHubAvatarIcon(
      githubAvatarIcon({ owner: 'acme', repo: 'app', host: 'acme.ghe.com' })
    )
  ).toBe(false)
  expect(isRenderableGitHubAvatarIcon(image('https://github.com:8443/octocat.png'))).toBe(false)
  expect(isRenderableGitHubAvatarIcon(image('http://github.com/octocat.png'))).toBe(false)
  expect(isRenderableGitHubAvatarIcon(image('not-a-url'))).toBe(false)
})

it('uses colored monograms for GHES avatars while keeping github.com avatars', () => {
  const ghesRepo = {
    id: 'ghes',
    displayName: 'billing-service',
    badgeColor: '#737373',
    addedAt: 1,
    repoIcon: githubAvatarIcon({ owner: 'acme', repo: 'billing-service', host: 'ghe.corp.example' })
  }
  const publicRepo = {
    id: 'pub',
    displayName: 'orca',
    badgeColor: '#737373',
    addedAt: 2,
    repoIcon: githubAvatarIcon({ owner: 'stablyai', repo: 'orca' })
  }
  const marks = resolveRepoMarkAppearances([ghesRepo, publicRepo])
  expect(marks.get(repoMarkKey(ghesRepo))).toEqual({
    icon: { type: 'letters', text: 'BS' },
    color: '#8b5cf6'
  })
  expect(marks.get(repoMarkKey(publicRepo))).toEqual({
    icon: {
      type: 'image',
      src: 'https://github.com/stablyai.png?size=64',
      source: 'github',
      label: 'stablyai/orca'
    },
    color: '#737373'
  })
})
