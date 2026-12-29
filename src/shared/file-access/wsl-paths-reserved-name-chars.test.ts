import { describe, expect, it } from 'vitest'
import {
  joinWslUncGitPath,
  parseWslUncPath,
  toLinuxPath,
  toWindowsWslDrivePath,
  toWindowsWslPath,
  toWindowsWslUncPath,
  windowsDrivePathToLinux
} from './wsl-paths'

// What `ls` on \\wsl.localhost and on a drvfs folder shows for these Linux names (checked on WSL 2).
describe('Linux names with characters a Windows path cannot hold', () => {
  it.each(['/home/u:a/.codex', '/tmp/a\\b/c', '/tmp/e*f g?h i|j k<l m>n o"p'])(
    'reads %s back as the same Linux path from its Windows form',
    (linuxPath) => {
      for (const windowsPath of [
        toWindowsWslUncPath(linuxPath, 'Ubuntu'),
        toWindowsWslUncPath(linuxPath, 'Ubuntu').replace(/\\/g, '/')
      ]) {
        expect(parseWslUncPath(windowsPath)?.linuxPath).toBe(linuxPath)
      }
    }
  )

  it('reads a drvfs Windows path back as the same Linux path', () => {
    const windowsPath = toWindowsWslDrivePath('/mnt/c/work/a\\b c:d')
    expect(windowsPath).toBe('C:\\work\\a\uF05Cb c\uF03Ad')
    expect(toLinuxPath(windowsPath!)).toBe('/mnt/c/work/a\\b c:d')
    expect(windowsDrivePathToLinux(windowsPath!, '/')).toBe('/c/work/a\\b c:d')
  })

  it('keeps paths outside a drvfs mount in the WSL namespace', () => {
    expect(toWindowsWslDrivePath('/mnt/c/../home')).toBeNull()
    expect(toWindowsWslPath('/mnt/c/../home', 'Ubuntu')).toBe(
      '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\..\\home'
    )
  })
})

describe('joinWslUncGitPath', () => {
  const base = String.raw`\\wsl.localhost\Ubuntu\home\u\repo`

  it('reads back as the Linux path git reported', () => {
    const joined = joinWslUncGitPath(`${base}\\`, 'dir/a\\b?.txt')
    expect(parseWslUncPath(joined!)?.linuxPath).toBe('/home/u/repo/dir/a\\b?.txt')
  })
})
