import { describe, expect, it } from 'vitest'
import { deriveGitRemoteIdentity, normalizeGitRemoteUrl } from './git-remote-identity'
import { getProjectIdentityKey } from '../../project/host-setup/project-host-setup-projection'
import { resolveImportedFolderProjectLink } from '../../project/host-setup/imported-folder-project-identity'

function repoWithOrigin(id: string, url: string) {
  return {
    id,
    upstream: undefined,
    repoIcon: undefined,
    gitRemoteIdentity: deriveGitRemoteIdentity(`origin\t${url} (fetch)\norigin\t${url} (push)\n`)
  }
}

describe('normalizeGitRemoteUrl', () => {
  it('keys Bitbucket Cloud SSH hosts as bitbucket.org', () => {
    expect(normalizeGitRemoteUrl('git@ssh.bitbucket.org:ws/repo.git')).toBe('bitbucket.org/ws/repo')
    expect(normalizeGitRemoteUrl('ssh://git@altssh.bitbucket.org:443/ws/repo.git')).toBe(
      'bitbucket.org/ws/repo'
    )
    expect(normalizeGitRemoteUrl('https://bitbucket.org/ws/repo.git')).toBe('bitbucket.org/ws/repo')
    expect(normalizeGitRemoteUrl('git@bitbucket.example.com:ws/repo.git')).toBe(
      'bitbucket.example.com/ws/repo'
    )
  })

  it('links an HTTPS Bitbucket clone into the project an SSH clone created', () => {
    const projectId = getProjectIdentityKey(
      repoWithOrigin('ssh-clone', 'git@ssh.bitbucket.org:ws/repo.git')
    )
    const httpsFolder = repoWithOrigin('https-clone', 'https://bitbucket.org/ws/repo.git')

    expect(projectId).toBe('git:bitbucket.org/ws/repo')
    expect(resolveImportedFolderProjectLink(httpsFolder, projectId, undefined)).toEqual({
      gitRemoteIdentity: httpsFolder.gitRemoteIdentity
    })
  })

  it('keeps a remote-keyed GitHub Enterprise project id stable when its web port changes', () => {
    const first = repoWithOrigin('first', 'https://ghe.example:8080/owner/repo.git')
    const refreshed = repoWithOrigin('first', 'https://ghe.example:8090/owner/repo.git')

    expect(refreshed.gitRemoteIdentity?.canonicalKey).toBe(first.gitRemoteIdentity?.canonicalKey)
    expect(getProjectIdentityKey(refreshed)).toBe(getProjectIdentityKey(first))
  })
})
