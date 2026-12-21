import { describe, expect, it } from 'vitest'
import { getExternalWorktreeParentPath } from './external-worktree-visibility'

describe('getExternalWorktreeParentPath', () => {
  it('keeps a literal backslash in a POSIX worktree path when splitting its parent', () => {
    expect(getExternalWorktreeParentPath('/work/projects/repo\\archive')).toBe('/work/projects')
    expect(getExternalWorktreeParentPath('/work/projects/repo\\archive/')).toBe('/work/projects')
  })

  it('still folds separators for Windows and WSL worktrees', () => {
    expect(getExternalWorktreeParentPath('C:\\work\\repo')).toBe('C:/work')
    expect(getExternalWorktreeParentPath('\\\\wsl$\\Ubuntu\\home\\u\\repo')).toBe(
      '//wsl$/Ubuntu/home/u'
    )
  })
})
