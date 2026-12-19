import { describe, expect, it } from 'vitest'
import { resolveImportedFolderProjectLink } from './imported-folder-project-identity'
import { getRepoForkParent } from './repo-fork-parent'

describe('getRepoForkParent', () => {
  it('omits self-referencing upstream metadata from #74139', () => {
    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: 'github.com/example-org/sample',
          remoteUrl: ''
        },
        upstream: { owner: 'example-org', repo: 'sample' }
      })
    ).toBeNull()

    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: 'github.com/example-org/sample',
          remoteUrl: 'https://github.com/Example-Org/Sample.git'
        },
        upstream: { owner: 'example-org', repo: 'sample', host: 'github.com' }
      })
    ).toBeNull()

    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: 'github.com/example-org/sample.git',
          remoteUrl: 'https://github.com/example-org/sample.GIT'
        },
        upstream: { owner: 'example-org', repo: 'sample', host: 'github.com' }
      })
    ).toBeNull()

    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'UPSTREAM',
          canonicalKey: 'github.com/example-org/sample',
          remoteUrl: 'https://github.com/example-org/sample.git'
        },
        upstream: { owner: 'example-org', repo: 'sample', host: 'github.com' }
      })
    ).toBeNull()

    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: 'ssh.github.com/example-org/sample',
          remoteUrl: 'ssh://git@ssh.github.com:443/example-org/sample.git'
        },
        upstream: { owner: 'example-org', repo: 'sample' }
      })
    ).toBeNull()

    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: 'github-work/example-org/sample',
          remoteUrl: 'git@github-work:example-org/sample.git'
        },
        upstream: { owner: 'example-org', repo: 'sample', host: 'git.corp.internal' }
      })
    ).toBeNull()

    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: 'github-work/example-org/sample',
          remoteUrl: 'git@github-work:/example-org/sample.git'
        },
        upstream: { owner: 'example-org', repo: 'sample', host: 'git.corp.internal' }
      })
    ).toBeNull()

    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: 'github-work/example-org/sample',
          remoteUrl: 'github-work:example-org/sample.git'
        },
        upstream: { owner: 'example-org', repo: 'sample', host: 'github.com' }
      })
    ).toBeNull()

    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: 'github-work/example-org/sample',
          remoteUrl: 'ssh://git@github-work/example-org/sample.git'
        },
        upstream: { owner: 'example-org', repo: 'sample', host: 'git.corp.internal' }
      })
    ).toBeNull()

    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: 'git.corp.internal/example-org/sample',
          remoteUrl: 'https://git.corp.internal:8443/example-org/sample.git'
        },
        upstream: { owner: 'example-org', repo: 'sample', host: 'git.corp.internal:8443' }
      })
    ).toBeNull()

    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: 'git.corp.internal/example-org/sample',
          remoteUrl: 'ssh://git@git.corp.internal:2222/example-org/sample.git'
        },
        upstream: { owner: 'example-org', repo: 'sample', host: 'git.corp.internal' }
      })
    ).toBeNull()

    expect(
      getRepoForkParent({
        kind: 'folder',
        gitRemoteIdentity: undefined,
        upstream: { owner: 'example-org', repo: 'sample' }
      })
    ).toBeNull()
  })

  it('keeps real fork parents for distinct origins, renamed forks, upstream remotes, and legacy rows', () => {
    const parent = { owner: 'example-org', repo: 'sample' }
    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: 'github.com/alice/sample',
          remoteUrl: 'https://github.com/alice/sample.git'
        },
        upstream: parent
      })
    ).toEqual(parent)

    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: 'github.com/example-org/sample-fork',
          remoteUrl: 'https://github.com/example-org/sample-fork.git'
        },
        upstream: parent
      })
    ).toEqual(parent)

    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'upstream',
          canonicalKey: 'github.com/example-org/sample',
          remoteUrl: 'https://github.com/example-org/sample.git'
        },
        upstream: parent
      })
    ).toEqual(parent)

    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: undefined,
        upstream: parent
      })
    ).toEqual(parent)

    const ghesParent = { owner: 'example-org', repo: 'sample', host: 'github.corp.example:8443' }
    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: 'github.corp.example/example-org/sample',
          remoteUrl: 'https://github.corp.example:9443/example-org/sample.git'
        },
        upstream: ghesParent
      })
    ).toEqual(ghesParent)

    const defaultHostParent = { owner: 'example-org', repo: 'sample', host: 'github.com' }
    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: 'localhost/example-org/sample',
          remoteUrl: 'http://localhost:3000/example-org/sample.git'
        },
        upstream: defaultHostParent
      })
    ).toEqual(defaultHostParent)

    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: 'github.corp.example/example-org/sample',
          remoteUrl: 'https://github.corp.example/example-org/sample.git'
        },
        upstream: parent
      })
    ).toEqual(parent)

    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: 'localhost/example-org/sample',
          remoteUrl: 'git://localhost/example-org/sample.git'
        },
        upstream: defaultHostParent
      })
    ).toEqual(defaultHostParent)

    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: 'c/example-org/sample',
          remoteUrl: 'C:/example-org/sample.git'
        },
        upstream: defaultHostParent
      })
    ).toEqual(defaultHostParent)

    expect(
      getRepoForkParent({
        kind: 'git',
        gitRemoteIdentity: {
          remoteName: 'origin',
          canonicalKey: '[2001:db8::1]/example-org/sample',
          remoteUrl: 'ssh://git@[2001:db8::1]/example-org/sample.git'
        },
        upstream: defaultHostParent
      })
    ).toEqual(defaultHostParent)
  })
})

describe('resolveImportedFolderProjectLink', () => {
  const providerIdentity = {
    provider: 'github' as const,
    owner: 'example-org',
    repo: 'sample'
  }

  it('records gitRemoteIdentity instead of stamping self-upstream for matching origin checkouts', () => {
    const remote = {
      remoteName: 'origin',
      canonicalKey: 'github.com/example-org/sample',
      remoteUrl: 'https://github.com/example-org/sample.git'
    }
    expect(
      resolveImportedFolderProjectLink(
        {
          id: 'repo-1',
          upstream: undefined,
          repoIcon: undefined,
          gitRemoteIdentity: remote
        },
        'github:example-org/sample',
        providerIdentity
      )
    ).toEqual({ gitRemoteIdentity: remote })

    const mixedCaseRemote = {
      remoteName: 'UPSTREAM',
      canonicalKey: 'github.com/example-org/sample',
      remoteUrl: 'https://github.com/example-org/sample.git'
    }
    expect(
      resolveImportedFolderProjectLink(
        {
          id: 'repo-mixed-upstream',
          upstream: undefined,
          repoIcon: undefined,
          gitRemoteIdentity: mixedCaseRemote
        },
        'github:example-org/sample',
        providerIdentity
      )
    ).toEqual({ gitRemoteIdentity: mixedCaseRemote })
  })

  it('keeps stamping upstream for upstream remotes, remoteless folders, and SSH host aliases', () => {
    const expected = { upstream: { owner: 'example-org', repo: 'sample' } }
    expect(
      resolveImportedFolderProjectLink(
        {
          id: 'repo-upstream',
          upstream: undefined,
          repoIcon: undefined,
          gitRemoteIdentity: {
            remoteName: 'upstream',
            canonicalKey: 'github.com/example-org/sample',
            remoteUrl: 'https://github.com/example-org/sample.git'
          }
        },
        'github:example-org/sample',
        providerIdentity
      )
    ).toEqual(expected)

    expect(
      resolveImportedFolderProjectLink(
        {
          id: 'repo-none',
          upstream: undefined,
          repoIcon: undefined,
          gitRemoteIdentity: null
        },
        'github:example-org/sample',
        providerIdentity
      )
    ).toEqual(expected)

    expect(
      resolveImportedFolderProjectLink(
        {
          id: 'repo-alias',
          upstream: undefined,
          repoIcon: undefined,
          gitRemoteIdentity: {
            remoteName: 'origin',
            canonicalKey: 'github-work/example-org/sample',
            remoteUrl: 'git@github-work:example-org/sample.git'
          }
        },
        'github:example-org/sample',
        providerIdentity
      )
    ).toEqual(expected)
  })

  it('still rejects an imported checkout whose origin points to another repository', () => {
    expect(() =>
      resolveImportedFolderProjectLink(
        {
          id: 'repo-wrong',
          upstream: undefined,
          repoIcon: undefined,
          gitRemoteIdentity: {
            remoteName: 'origin',
            canonicalKey: 'github.com/other-org/other',
            remoteUrl: 'https://github.com/other-org/other.git'
          }
        },
        'github:example-org/sample',
        providerIdentity
      )
    ).toThrow(/other-org\/other/)
  })
})
