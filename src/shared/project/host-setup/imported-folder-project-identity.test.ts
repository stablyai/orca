import { expect, it } from 'vitest'
import { deriveGitRemoteIdentity } from '../../git/remotes/git-remote-identity'
import { githubAvatarIcon } from '../../repository/appearance/repo-icon'
import { getProjectIdentityKey } from './project-host-setup-projection'
import { resolveImportedFolderProjectLink } from './imported-folder-project-identity'

const provider = { provider: 'github' as const, owner: 'example-org', repo: 'sample' }
const projectId = 'github:example-org/sample'

function folderWithRemote(name: string, url: string) {
  return {
    id: 'folder',
    linkedFolderProjectId: undefined,
    upstream: undefined,
    repoIcon: undefined,
    gitRemoteIdentity: deriveGitRemoteIdentity(`${name}\t${url} (fetch)\n`)
  }
}

it('never records a folder whose origin names the project as a fork of itself', () => {
  const plain = folderWithRemote('origin', 'git@github.com:example-org/sample.git')
  const transferred = {
    ...plain,
    upstream: { owner: 'old-org', repo: 'sample' },
    repoIcon: githubAvatarIcon({ owner: 'old-org', repo: 'sample' })
  }

  for (const folder of [plain, transferred]) {
    const linked = { ...folder, ...resolveImportedFolderProjectLink(folder, projectId, provider) }
    expect(linked.upstream).toBeNull()
    expect(getProjectIdentityKey(linked)).toBe(projectId)
  }
})

it('keeps the upstream stamp when origin does not name the project', () => {
  for (const folder of [
    folderWithRemote('upstream', 'https://github.com/example-org/sample.git'),
    folderWithRemote('origin', 'git@github-work:example-org/sample.git'),
    { ...folderWithRemote('origin', ''), gitRemoteIdentity: undefined }
  ]) {
    expect(resolveImportedFolderProjectLink(folder, projectId, provider)).toEqual({
      upstream: { owner: 'example-org', repo: 'sample' }
    })
  }
})
