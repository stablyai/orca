import { describe, expect, it } from 'vitest'
import { normalizeGitRemoteUrl, sameGitRemoteProjectKey } from './git-remote-identity'
import { resolveImportedFolderProjectLink } from '../../project/host-setup/imported-folder-project-identity'

describe('sameGitRemoteProjectKey', () => {
  it('folds the Bitbucket Cloud SSH hosts onto the HTTPS host', () => {
    expect(sameGitRemoteProjectKey('ssh.bitbucket.org/ws/repo', 'bitbucket.org/ws/repo')).toBe(true)
    expect(sameGitRemoteProjectKey('altssh.bitbucket.org/ws/repo', 'bitbucket.org/ws/repo')).toBe(
      true
    )
    expect(sameGitRemoteProjectKey('bitbucket.org/ws/repo', 'bitbucket.org/ws/repo')).toBe(true)
  })

  it('keeps unrelated hosts and paths apart', () => {
    expect(sameGitRemoteProjectKey('ssh.bitbucket.org/ws/repo', 'gitlab.com/ws/repo')).toBe(false)
    expect(sameGitRemoteProjectKey('ssh.bitbucket.org/ws/repo', 'bitbucket.org/ws/other')).toBe(
      false
    )
    expect(sameGitRemoteProjectKey(null, 'bitbucket.org/ws/repo')).toBe(false)
  })

  it('folds the GitHub and GitLab SSH aliases the same way', () => {
    expect(sameGitRemoteProjectKey('ssh.github.com/ws/repo', 'github.com/ws/repo')).toBe(true)
    expect(sameGitRemoteProjectKey('altssh.gitlab.com/ws/repo', 'gitlab.com/ws/repo')).toBe(true)
  })
})

describe('resolveImportedFolderProjectLink with alias host forms', () => {
  const sshFolder = {
    id: 'r1',
    upstream: undefined,
    repoIcon: undefined,
    gitRemoteIdentity: {
      canonicalKey: normalizeGitRemoteUrl('git@ssh.bitbucket.org:ws/repo.git')!,
      remoteName: 'origin',
      remoteUrl: 'git@ssh.bitbucket.org:ws/repo.git'
    }
  }

  it('links an SSH clone into the project the HTTPS clone keyed', () => {
    expect(
      resolveImportedFolderProjectLink(sshFolder, 'git:bitbucket.org/ws/repo', undefined)
    ).toEqual({ gitRemoteIdentity: sshFolder.gitRemoteIdentity })
  })

  it('links an HTTPS clone into the project the SSH clone keyed', () => {
    const httpsFolder = {
      ...sshFolder,
      gitRemoteIdentity: {
        canonicalKey: 'bitbucket.org/ws/repo',
        remoteName: 'origin',
        remoteUrl: 'https://bitbucket.org/ws/repo.git'
      }
    }
    expect(
      resolveImportedFolderProjectLink(httpsFolder, 'git:ssh.bitbucket.org/ws/repo', undefined)
    ).toEqual({ gitRemoteIdentity: httpsFolder.gitRemoteIdentity })
  })

  it('still refuses a different repository', () => {
    expect(() =>
      resolveImportedFolderProjectLink(sshFolder, 'git:bitbucket.org/ws/other', undefined)
    ).toThrow('Imported folder resolves to project')
  })
})
