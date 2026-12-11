import { describe, expect, it } from 'vitest'
import { deriveGitRemoteIdentity, normalizeGitRemoteUrl } from './git-remote-identity'
import { getProjectIdentityKey } from '../../project/host-setup/project-host-setup-projection'
import { resolveImportedFolderProjectLink } from '../../project/host-setup/imported-folder-project-identity'

const azureHttpsKey = 'dev.azure.com/myorg/Proj/_git/Repo'
const visualStudioHttpsKey = 'myorg.visualstudio.com/Proj/_git/Repo'

function repoWithOrigin(id: string, url: string) {
  return {
    id,
    upstream: undefined,
    repoIcon: undefined,
    gitRemoteIdentity: deriveGitRemoteIdentity(`origin\t${url} (fetch)\norigin\t${url} (push)\n`)
  }
}

describe('normalizeGitRemoteUrl', () => {
  it('maps Azure DevOps SSH and HTTPS clone URLs of one repo onto the HTTPS key', () => {
    expect(normalizeGitRemoteUrl('https://myorg@dev.azure.com/myorg/Proj/_git/Repo')).toBe(
      azureHttpsKey
    )
    expect(normalizeGitRemoteUrl('git@ssh.dev.azure.com:v3/myorg/Proj/Repo')).toBe(azureHttpsKey)
    expect(normalizeGitRemoteUrl('ssh://git@ssh.dev.azure.com/v3/myorg/Proj/Repo')).toBe(
      azureHttpsKey
    )
    expect(normalizeGitRemoteUrl('git@ssh.dev.azure.com:v3/myorg/Proj/Repo.git')).toBe(
      azureHttpsKey
    )
    expect(normalizeGitRemoteUrl('git+ssh://git@ssh.dev.azure.com/v3/myorg/Proj/Repo')).toBe(
      azureHttpsKey
    )
    expect(normalizeGitRemoteUrl('https://ssh.dev.azure.com/v3/myorg/Proj/Repo')).toBe(
      'ssh.dev.azure.com/v3/myorg/Proj/Repo'
    )
    expect(normalizeGitRemoteUrl('git@ssh.dev.azure.com:v3/myorg/Team Project/Repo')).toBe(
      'dev.azure.com/myorg/Team%20Project/_git/Repo'
    )
    expect(normalizeGitRemoteUrl('https://dev.azure.com/myorg/Team Project/_git/Repo')).toBe(
      'dev.azure.com/myorg/Team%20Project/_git/Repo'
    )
    expect(normalizeGitRemoteUrl('git@ssh.dev.azure.com:v3/myorg/Proj/Repo.git.git')).toBe(
      'dev.azure.com/myorg/Proj/_git/Repo.git'
    )
    expect(normalizeGitRemoteUrl('https://dev.azure.com/myorg/Proj/_git/Repo.git.git')).toBe(
      'dev.azure.com/myorg/Proj/_git/Repo.git'
    )
  })

  it("maps vs-ssh.visualstudio.com onto that org's HTTPS key", () => {
    expect(normalizeGitRemoteUrl('git@vs-ssh.visualstudio.com:v3/myorg/Proj/Repo')).toBe(
      visualStudioHttpsKey
    )
    expect(normalizeGitRemoteUrl('https://myorg.visualstudio.com/Proj/_git/Repo')).toBe(
      visualStudioHttpsKey
    )
  })

  it('leaves a non-v3 Azure SSH path, a GitHub remote, and a Windows drive path as they are', () => {
    expect(normalizeGitRemoteUrl('git@ssh.dev.azure.com:v3/myorg/Proj/Repo/extra')).toBe(
      'ssh.dev.azure.com/v3/myorg/Proj/Repo/extra'
    )
    expect(normalizeGitRemoteUrl('git@vs-ssh.visualstudio.com:v3/-bad/Proj/Repo')).toBe(
      'vs-ssh.visualstudio.com/v3/-bad/Proj/Repo'
    )
    expect(normalizeGitRemoteUrl('git@github.com:org/repo.git')).toBe('github.com/org/repo')
    expect(normalizeGitRemoteUrl('https://github.com/org/repo.git')).toBe('github.com/org/repo')
    expect(normalizeGitRemoteUrl('C:\\repo')).toBeNull()
  })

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

describe('deriveGitRemoteIdentity', () => {
  it('records the Azure HTTPS key for an SSH origin fetch line', () => {
    expect(
      deriveGitRemoteIdentity('origin\tgit@ssh.dev.azure.com:v3/myorg/Proj/Repo (fetch)\n')
    ).toEqual({
      canonicalKey: azureHttpsKey,
      remoteName: 'origin',
      remoteUrl: 'git@ssh.dev.azure.com:v3/myorg/Proj/Repo'
    })
  })
})
