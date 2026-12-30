import { describe, expect, it } from 'vitest'
import { resolveGitMetadataPath, resolveWorktreeHostPath } from './git-metadata-path'

describe('resolveGitMetadataPath', () => {
  it('maps a drvfs pointer to its drive spelling on a Windows host with no distro context', () => {
    expect(
      resolveGitMetadataPath(
        String.raw`C:\Users\me\repo`,
        '/mnt/c/Users/me/repo/.git/worktrees/feature',
        { platform: 'win32' }
      )
    ).toBe(String.raw`C:\Users\me\repo\.git\worktrees\feature`)
  })

  it('maps a guest pointer through the distro encoded by a WSL UNC base', () => {
    expect(
      resolveGitMetadataPath(
        String.raw`\\wsl.localhost\Debian\home\me\repo`,
        '/home/me/repo/.git',
        { platform: 'win32' }
      )
    ).toBe(String.raw`\\wsl.localhost\Debian\home\me\repo\.git`)
  })

  it('maps a guest pointer through a caller-named distro when the base encodes none', () => {
    expect(
      resolveGitMetadataPath(String.raw`C:\Users\me\repo`, '/home/me/repo/.git', {
        platform: 'win32',
        wslDistro: 'Ubuntu'
      })
    ).toBe(String.raw`\\wsl.localhost\Ubuntu\home\me\repo\.git`)
  })

  it('lets the distro encoded by a WSL UNC base outrank the caller-named one', () => {
    expect(
      resolveGitMetadataPath(
        String.raw`\\wsl.localhost\Debian\home\me\repo`,
        '/home/me/repo/.git',
        { platform: 'win32', wslDistro: 'Ubuntu' }
      )
    ).toBe(String.raw`\\wsl.localhost\Debian\home\me\repo\.git`)
  })

  it('ignores a caller-named distro on a POSIX host', () => {
    // A POSIX reader is already in the pointer's namespace; a UNC path there would be a filename.
    expect(
      resolveGitMetadataPath('/repo', '/home/me/repo/.git', {
        platform: 'linux',
        wslDistro: 'Ubuntu'
      })
    ).toBe('/home/me/repo/.git')
    expect(
      resolveGitMetadataPath('/repo', '/mnt/c/repo/.git', {
        platform: 'darwin',
        wslDistro: 'Ubuntu'
      })
    ).toBe('/mnt/c/repo/.git')
  })
})

describe('resolveWorktreeHostPath', () => {
  it.each([' ', '\u3000'])('preserves trailing %j in a WSL directory', (space) => {
    expect(
      resolveWorktreeHostPath(`/home/dev/feature${space}`, {
        platform: 'win32',
        wslDistro: 'Ubuntu'
      })
    ).toBe(`\\\\wsl.localhost\\Ubuntu\\home\\dev\\feature${space}`)
  })

  // Gitfile payloads end with newlines; directory-name whitespace is real and must survive.
  it.each(['/repo/my feature ', ' /repo/my feature'])(
    'keeps whitespace that belongs to the directory name (%j)',
    (worktreePath) => {
      expect(resolveWorktreeHostPath(worktreePath, { platform: 'linux' })).toBe(worktreePath)
      expect(resolveWorktreeHostPath(worktreePath, { platform: 'win32' })).toBe(worktreePath)
    }
  )
})
