import { describe, expect, it } from 'vitest'
import { deriveGitRemoteIdentity, normalizeGitRemoteUrl } from './git-remote-identity'
import {
  remoteForProjectSetup,
  isLinkedAzureRemote
} from '../../project/host-setup/azure-setup-remote'
import { getProjectIdentityKey } from '../../project/host-setup/project-host-setup-projection'
import {
  resolveExplicitFolderLink,
  resolveImportedFolderProjectLink
} from '../../project/host-setup/imported-folder-project-identity'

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
})

describe('Azure DevOps project setup', () => {
  it('retains the selected project ID and the clone URL without re-keying standalone SSH projects', () => {
    const ssh = 'git@ssh.dev.azure.com:v3/org/Proj/Repo'
    const remote = repoWithOrigin('new', ssh).gitRemoteIdentity!
    const linked = remoteForProjectSetup(remote, 'git:dev.azure.com/org/Proj/_git/Repo')
    expect(linked.canonicalKey).toBe('dev.azure.com/org/Proj/_git/Repo')
    expect(linked.remoteUrl).toBe(ssh)
    expect(remote.canonicalKey).toBe('ssh.dev.azure.com/v3/org/Proj/Repo')
    expect(isLinkedAzureRemote(linked, 'ssh.dev.azure.com/v3/org/Proj/Repo')).toBe(true)
    expect(isLinkedAzureRemote(linked, 'ssh.dev.azure.com/v3/org/Other/Repo')).toBe(false)
    expect(() =>
      resolveExplicitFolderLink(
        {
          id: 'copy',
          path: 'Repo',
          displayName: 'Repo',
          badgeColor: '',
          addedAt: 0,
          gitRemoteIdentity: linked
        },
        { projectId: 'git:ssh.dev.azure.com/v3/org/Proj/Repo', path: 'Repo', hostId: 'local' },
        undefined
      )
    ).toThrow()
  })

  it.each([
    'v3/other/Proj/Repo',
    'v3/org/Other/Repo',
    'v3/org/Proj/Other',
    'v3/org/Proj/Repo/extra'
  ])('refuses a mismatched or longer SSH path %s', (path) => {
    const remote = repoWithOrigin('new', `git@ssh.dev.azure.com:${path}`).gitRemoteIdentity!
    expect(remoteForProjectSetup(remote, 'git:dev.azure.com/org/Proj/_git/Repo').canonicalKey).toBe(
      `ssh.dev.azure.com/${path}`
    )
  })
})
