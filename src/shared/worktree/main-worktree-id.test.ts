import { describe, expect, it } from 'vitest'
import { getRepoMainWorktreeId } from './id'

describe('getRepoMainWorktreeId', () => {
  it('spells a Git checkout on a Windows drive the way Git lists it', () => {
    expect(
      getRepoMainWorktreeId({
        id: 'repo',
        path: 'C:\\Users\\me\\app',
        kind: undefined,
        folderUpgradeGitRootPath: undefined
      })
    ).toBe('repo::C:/Users/me/app')
    expect(
      getRepoMainWorktreeId({
        id: 'repo',
        path: 'C:\\Users\\me\\app',
        kind: 'git' as const,
        folderUpgradeGitRootPath: undefined
      })
    ).toBe('repo::C:/Users/me/app')
  })

  it('refuses a narrowed { id, path } at compile time', () => {
    // @ts-expect-error kind and folderUpgradeGitRootPath decide the spelling, so they must be passed.
    expect(getRepoMainWorktreeId({ id: 'repo', path: '/x' })).toBe('repo::/x')
  })

  it('keeps the saved spelling for folder projects, folder upgrades and non-drive paths', () => {
    expect(
      getRepoMainWorktreeId({
        id: 'repo',
        path: 'C:\\Users\\me\\notes',
        kind: 'folder' as const,
        folderUpgradeGitRootPath: undefined
      })
    ).toBe('repo::C:\\Users\\me\\notes')
    expect(
      getRepoMainWorktreeId({
        id: 'repo',
        path: 'C:\\Users\\me\\app',
        kind: 'git' as const,
        folderUpgradeGitRootPath: 'C:\\Users\\me\\app'
      })
    ).toBe('repo::C:\\Users\\me\\app')
    expect(
      getRepoMainWorktreeId({
        id: 'repo',
        path: '/home/me/app',
        kind: undefined,
        folderUpgradeGitRootPath: undefined
      })
    ).toBe('repo::/home/me/app')
    expect(
      getRepoMainWorktreeId({
        id: 'repo',
        path: '\\\\wsl.localhost\\Ubuntu\\app',
        kind: undefined,
        folderUpgradeGitRootPath: undefined
      })
    ).toBe('repo::\\\\wsl.localhost\\Ubuntu\\app')
  })
})
