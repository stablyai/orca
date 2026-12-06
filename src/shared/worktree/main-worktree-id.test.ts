import { describe, expect, it } from 'vitest'
import { getRepoMainWorktreeId } from './id'

describe('getRepoMainWorktreeId', () => {
  it('spells a Git checkout on a Windows drive the way Git lists it', () => {
    expect(getRepoMainWorktreeId({ id: 'repo', path: 'C:\\Users\\me\\app' })).toBe(
      'repo::C:/Users/me/app'
    )
    expect(getRepoMainWorktreeId({ id: 'repo', path: 'C:\\Users\\me\\app', kind: 'git' })).toBe(
      'repo::C:/Users/me/app'
    )
  })

  it('keeps the saved spelling for folder projects, folder upgrades and non-drive paths', () => {
    expect(
      getRepoMainWorktreeId({ id: 'repo', path: 'C:\\Users\\me\\notes', kind: 'folder' })
    ).toBe('repo::C:\\Users\\me\\notes')
    expect(
      getRepoMainWorktreeId({
        id: 'repo',
        path: 'C:\\Users\\me\\app',
        folderUpgradeGitRootPath: 'C:\\Users\\me\\app'
      })
    ).toBe('repo::C:\\Users\\me\\app')
    expect(getRepoMainWorktreeId({ id: 'repo', path: '/home/me/app' })).toBe('repo::/home/me/app')
    expect(getRepoMainWorktreeId({ id: 'repo', path: '\\\\wsl.localhost\\Ubuntu\\app' })).toBe(
      'repo::\\\\wsl.localhost\\Ubuntu\\app'
    )
  })
})
