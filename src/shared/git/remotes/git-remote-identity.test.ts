import { describe, expect, it } from 'vitest'
import { deriveGitRemoteIdentity, normalizeGitRemoteUrl } from './git-remote-identity'
import {
  getProjectIdForProviderIdentity,
  getProjectIdentityKey
} from '../../project/host-setup/project-host-setup-projection'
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
})

describe('resolveImportedFolderProjectLink provider identity', () => {
  const provider = { provider: 'github' as const, owner: 'example-org', repo: 'sample' }
  const projectId = getProjectIdForProviderIdentity(provider)

  it('links a folder whose origin already names the project by remote identity instead of naming itself as its upstream', () => {
    const folder = repoWithOrigin('checkout', 'git@github.com:example-org/sample.git')

    expect(resolveImportedFolderProjectLink(folder, projectId, provider)).toEqual({
      gitRemoteIdentity: folder.gitRemoteIdentity
    })
  })

  it('still stamps upstream when the folder has no GitHub-parseable remote', () => {
    const folder = {
      id: 'empty-folder',
      upstream: undefined,
      repoIcon: undefined,
      gitRemoteIdentity: undefined
    }

    expect(resolveImportedFolderProjectLink(folder, projectId, provider)).toEqual({
      upstream: { owner: 'example-org', repo: 'sample' }
    })
  })
})
