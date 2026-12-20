import { describe, expect, it } from 'vitest'
import { deriveGitRemoteIdentity, normalizeGitRemoteUrl } from './git-remote-identity'
import {
  azureSetupTransport,
  canLinkAzureProject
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
  const key = 'dev.azure.com/org/Proj/_git/Repo'
  const ssh = repoWithOrigin('new', 'git@ssh.dev.azure.com:v3/org/Proj/Repo')

  it('keeps the selected ID during a refresh without changing the raw SSH identity', () => {
    const source = repoWithOrigin('source', 'https://dev.azure.com/org/Proj/_git/Repo')
    const transport = azureSetupTransport(source.gitRemoteIdentity, key)
    expect(canLinkAzureProject(ssh.gitRemoteIdentity!, key, transport)).toBe(true)
    const linked = { ...ssh, linkedAzureRemoteKey: key }
    expect(getProjectIdentityKey(linked)).toBe('git:dev.azure.com/org/Proj/_git/Repo')
    expect(getProjectIdentityKey(ssh)).toBe('git:ssh.dev.azure.com/v3/org/Proj/Repo')
    const changed = repoWithOrigin('new', 'git@ssh.dev.azure.com:v3/org/Other/Repo')
    expect(getProjectIdentityKey({ ...changed, linkedAzureRemoteKey: key })).toBe(
      'git:ssh.dev.azure.com/v3/org/Other/Repo'
    )
    expect(() =>
      resolveExplicitFolderLink(
        { ...linked, path: 'Repo', displayName: 'Repo', badgeColor: '', addedAt: 0 },
        { projectId: 'git:ssh.dev.azure.com/v3/org/Proj/Repo', path: 'Repo', hostId: 'local' },
        undefined
      )
    ).toThrow()
  })

  it('does not use a fork’s upstream to create or retain an Azure link', () => {
    const upstream = deriveGitRemoteIdentity(
      'origin\tgit@ssh.dev.azure.com:v3/org/Proj/Fork (fetch)\n' +
        'upstream\tgit@ssh.dev.azure.com:v3/org/Proj/Repo (fetch)\n'
    )!
    expect(canLinkAzureProject(upstream, key, 'https')).toBe(false)
    const refreshed = { ...ssh, gitRemoteIdentity: upstream, linkedAzureRemoteKey: key }
    expect(getProjectIdentityKey(refreshed)).toBe('git:ssh.dev.azure.com/v3/org/Proj/Repo')
  })

  it('rejects a nonstandard port on either endpoint, even though the keys omit ports', () => {
    const source = repoWithOrigin('source', 'https://dev.azure.com:8443/org/Proj/_git/Repo')
    const transport = azureSetupTransport(source.gitRemoteIdentity, key)
    expect(canLinkAzureProject(ssh.gitRemoteIdentity!, key, transport)).toBe(false)
    const alternate = repoWithOrigin('new', 'ssh://git@ssh.dev.azure.com:2222/v3/org/Proj/Repo')
    expect(canLinkAzureProject(alternate.gitRemoteIdentity!, key, 'https')).toBe(false)
  })
})
