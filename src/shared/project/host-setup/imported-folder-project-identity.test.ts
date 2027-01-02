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

it('allows only github.com and pre-inlined raster data URLs as GitHub avatars', () => {
  const gh = (src: string) => ({ type: 'image', src, source: 'github' })
  for (const allowed of [
    githubAvatarIcon({ owner: 'octocat', repo: 'hello' }),
    gh('https://GITHUB.COM:443/octocat.png?size=64'),
    gh('data:image/png;base64,abc'),
    gh('DATA:image/png;base64,abc'),
    {
      type: 'image',
      src: 'https://www.google.com/s2/favicons?domain=example.com',
      source: 'favicon'
    }
  ]) {
    expect(isRenderableGitHubAvatarIcon(allowed)).toBe(true)
  }
  for (const blocked of [
    githubAvatarIcon({ owner: 'acme', repo: 'app', host: 'ghe.corp.example' }),
    githubAvatarIcon({ owner: 'acme', repo: 'app', host: 'acme.ghe.com' }),
    gh('https://github.com:8443/octocat.png'),
    gh('https://user@github.com/octocat.png'),
    gh('http://github.com/octocat.png'),
    gh('data:image/svg+xml;base64,PHN2Zz4='),
    gh('data:text/html,<script/>'),
    gh('data:broken'),
    gh('not-a-url')
  ]) {
    expect(isRenderableGitHubAvatarIcon(blocked)).toBe(false)
  }
})

it('uses colored monograms for GHES avatars while preserving GHES project identity', () => {
  const ghes = {
    id: 'ghes',
    displayName: 'billing-service',
    badgeColor: '#737373',
    addedAt: 1,
    repoIcon: githubAvatarIcon({ owner: 'acme', repo: 'billing-service', host: 'ghe.corp.example' })
  }
  const gheCloud = {
    id: 'ghe-cloud',
    displayName: 'ledger-api',
    badgeColor: '#737373',
    addedAt: 2,
    repoIcon: githubAvatarIcon({ owner: 'acme', repo: 'ledger-api', host: 'acme.ghe.com' })
  }
  const pub = {
    id: 'pub',
    displayName: 'orca',
    badgeColor: '#737373',
    addedAt: 3,
    repoIcon: githubAvatarIcon({ owner: 'stablyai', repo: 'orca' })
  }
  const marks = resolveRepoMarkAppearances([ghes, gheCloud, pub])
  expect(marks.get(repoMarkKey(ghes))).toEqual({
    icon: { type: 'letters', text: 'BS' },
    color: '#8b5cf6'
  })
  expect(marks.get(repoMarkKey(gheCloud))).toEqual({
    icon: { type: 'letters', text: 'LA' },
    color: '#ec4899'
  })
  expect(marks.get(repoMarkKey(pub))).toEqual({
    icon: {
      type: 'image',
      src: 'https://github.com/stablyai.png?size=64',
      source: 'github',
      label: 'stablyai/orca'
    },
    color: '#737373'
  })
  expect(getProjectIdentityKey(ghes)).toBe('github:ghe.corp.example/acme/billing-service')
  expect(getProjectIdentityKey(gheCloud)).toBe('github:acme.ghe.com/acme/ledger-api')
})
