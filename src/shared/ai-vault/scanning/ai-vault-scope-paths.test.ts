import { describe, expect, it } from 'vitest'

import { composeWorktreeId } from '../../worktree/id'
import {
  deriveAiVaultScopeSessionPaths,
  deriveAiVaultWorkspaceScopePaths
} from './ai-vault-scope-paths'

const repoId = 'repo-1'

function workspace(path: string, taskFolderRoot?: string, priorPath?: string) {
  return {
    id: composeWorktreeId(repoId, path),
    path,
    repoId,
    priorWorktreeIds: priorPath ? [composeWorktreeId(repoId, priorPath)] : [],
    ...(taskFolderRoot !== undefined ? { taskFolderRoot } : {})
  }
}

describe('deriveAiVaultWorkspaceScopePaths task folder root', () => {
  it('covers the checkout with its task folder root and keeps a prior checkout', () => {
    expect(
      deriveAiVaultWorkspaceScopePaths(workspace('/work/task/repo', '/work/task', '/work/old'), [])
    ).toEqual(['/work/task', '/work/old'])
  })

  it('covers the task folder root of another workspace in project scope', () => {
    expect(
      deriveAiVaultScopeSessionPaths(
        workspace('/work/active/repo'),
        [workspace('/work/other/repo', '/work/other')],
        { scope: 'project' }
      )
    ).toEqual(['/work/active/repo', '/work/other'])
  })
})
