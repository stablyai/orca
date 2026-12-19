import { describe, expect, it } from 'vitest'
import { deriveGitRemoteIdentity } from '../../git/remotes/git-remote-identity'
import {
  getProjectIdForProviderIdentity,
  getProjectIdentityKey
} from './project-host-setup-projection'
import { resolveImportedFolderProjectLink } from './imported-folder-project-identity'

function repoWithOrigin(id: string, url: string) {
  return {
    id,
    upstream: undefined,
    repoIcon: undefined,
    gitRemoteIdentity: deriveGitRemoteIdentity(`origin\t${url} (fetch)\norigin\t${url} (push)\n`)
  }
}

describe('resolveImportedFolderProjectLink provider identity', () => {
  const provider = { provider: 'github' as const, owner: 'example-org', repo: 'sample' }
  const projectId = getProjectIdForProviderIdentity(provider)

  it('links a folder whose origin already names the project by remote identity instead of naming itself as its upstream', () => {
    const folder = repoWithOrigin('checkout', 'git@github.com:example-org/sample.git')

    expect(resolveImportedFolderProjectLink(folder, projectId, provider)).toEqual({
      gitRemoteIdentity: folder.gitRemoteIdentity
    })
  })

  it('keeps host evidence behind the remote when an SSH alias projects to the selected host', () => {
    const folder = repoWithOrigin('alias-folder', 'git@github-work:example-org/sample.git')

    const result = resolveImportedFolderProjectLink(folder, projectId, provider)
    expect(
      getProjectIdentityKey({
        id: 'alias-folder',
        linkedFolderProjectId: undefined,
        repoIcon: undefined,
        upstream: undefined,
        ...result
      })
    ).toBe(projectId)
  })

  it('clears a stale upstream when linking by the folder remote that names the project', () => {
    const folder = {
      ...repoWithOrigin('stale-folder', 'git@github.com:example-org/sample.git'),
      upstream: { owner: 'other-org', repo: 'other' } as never
    }

    const result = resolveImportedFolderProjectLink(folder, projectId, provider)
    expect(result).toEqual({ gitRemoteIdentity: folder.gitRemoteIdentity, upstream: null })
    expect(
      getProjectIdentityKey({
        id: 'stale-folder',
        linkedFolderProjectId: undefined,
        repoIcon: undefined,
        ...result
      })
    ).toBe(projectId)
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
