import { describe, expect, it } from 'vitest'

import { AI_VAULT_SCOPE_PATHS_MAX_COUNT } from '../contracts/ai-vault-types'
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

describe('deriveAiVaultScopeSessionPaths prior checkouts in project scope', () => {
  it('keeps the prior checkout of another moved workspace', () => {
    expect(
      deriveAiVaultScopeSessionPaths(
        workspace('/new/app-feature'),
        [workspace('/new/app', undefined, '/old/app'), workspace('/new/app-feature')],
        { scope: 'project' }
      )
    ).toEqual(['/new/app-feature', '/new/app', '/old/app'])
  })

  it('leaves a prior checkout to the live workspace that now owns it', () => {
    expect(
      deriveAiVaultScopeSessionPaths(
        workspace('/new/app-feature'),
        [
          workspace('/new/app', undefined, '/old/app'),
          {
            ...workspace('/old/app'),
            repoId: 'repo-2',
            id: composeWorktreeId('repo-2', '/old/app')
          }
        ],
        { scope: 'project' }
      )
    ).toEqual(['/new/app-feature', '/new/app'])
  })

  it('adds sibling prior checkouts only into slots left under the host scope cap', () => {
    const siblings = Array.from({ length: AI_VAULT_SCOPE_PATHS_MAX_COUNT - 4 }, (_, index) =>
      workspace(`/new/sibling-${index}`)
    )
    const scopePaths = (setupPaths: string[]) =>
      deriveAiVaultScopeSessionPaths(
        workspace('/new/active'),
        [workspace('/new/app', undefined, '/old/app'), ...siblings],
        {
          scope: 'project',
          activeProjectKey: 'repo:repo-1',
          projectHostSetupProjection: {
            setups: setupPaths.map((path) => ({ projectId: 'repo:repo-1', repoId, path }))
          }
        }
      )

    expect(scopePaths(['/setup/a'])).toEqual([
      '/new/active',
      '/new/app',
      ...siblings.map((sibling) => sibling.path),
      '/setup/a',
      '/old/app'
    ])
    const full = scopePaths(['/setup/a', '/setup/b'])
    expect(full).toHaveLength(AI_VAULT_SCOPE_PATHS_MAX_COUNT)
    expect(full).not.toContain('/old/app')
    expect(full.at(-1)).toBe('/setup/b')
  })
})
