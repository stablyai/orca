import { expect, it } from 'vitest'
import { getGitRemoteProviderIdentity, isGitHubBackedRepo } from './project-host-setup-projection'
import type { Repo } from '../../repository/repo-types'

// No canonicalKey: the URL parse is the only thing that can resolve these remotes.
function repoWithRemote(remoteUrl: string) {
  return {
    gitRemoteIdentity: { remoteName: 'origin', remoteUrl }
  } as unknown as Pick<Repo, 'gitRemoteIdentity'>
}

it('resolves a Teleport transport remote to its GitHub identity', () => {
  // Why: `tsh git config update` rewrites origin to this URL for Teleport's GitHub integration.
  expect(
    getGitRemoteProviderIdentity(repoWithRemote('teleport://github.com/gravitational/teleport.git'))
  ).toEqual({ provider: 'github', owner: 'gravitational', repo: 'teleport' })
})

it('keeps the SSH/git transport schemes resolving as before', () => {
  for (const remoteUrl of [
    'https://github.com/gravitational/teleport.git',
    'http://github.com/gravitational/teleport.git',
    'ssh://github.com/gravitational/teleport.git',
    'git+ssh://git@github.com/gravitational/teleport.git',
    'git://github.com/gravitational/teleport.git'
  ]) {
    expect(getGitRemoteProviderIdentity(repoWithRemote(remoteUrl))).toEqual({
      provider: 'github',
      owner: 'gravitational',
      repo: 'teleport'
    })
  }
})

it('still rejects unrelated transports', () => {
  expect(
    getGitRemoteProviderIdentity(repoWithRemote('ftp://github.com/gravitational/teleport.git'))
  ).toBeNull()
})

it('counts a Teleport-backed repo as GitHub-backed so Tasks can list its issues', () => {
  expect(
    isGitHubBackedRepo({
      gitRemoteIdentity: {
        remoteName: 'origin',
        remoteUrl: 'teleport://github.com/gravitational/teleport.git'
      }
    } as unknown as Pick<Repo, 'upstream' | 'repoIcon' | 'gitRemoteIdentity'>)
  ).toBe(true)
})
