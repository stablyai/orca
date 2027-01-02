import { describe, expect, it } from 'vitest'
import { resolveCallerLocalPath } from './caller-local-path'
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

  it('encodes Linux filename characters when resolving a WSL caller path', () => {
    const localhost = String.raw`\\wsl.localhost\Ubuntu\home\u\proj`
    const dollar = String.raw`\\wsl$\Ubuntu\home\u\proj`
    expect(resolveCallerLocalPath('/home/u/a\\b.txt', localhost, 'Ubuntu')).toBe(
      '\\\\wsl.localhost\\Ubuntu\\home\\u\\a\uF05Cb.txt'
    )
    expect(resolveCallerLocalPath('/home/u/a:b.txt', localhost, 'Ubuntu')).toBe(
      '\\\\wsl.localhost\\Ubuntu\\home\\u\\a\uF03Ab.txt'
    )
    expect(resolveCallerLocalPath('/home/u/a*b.txt', dollar, 'Ubuntu')).toBe(
      '\\\\wsl$\\Ubuntu\\home\\u\\a\uF02Ab.txt'
    )
    expect(resolveCallerLocalPath('/home/u/a?b.txt', dollar, 'Ubuntu')).toBe(
      '\\\\wsl$\\Ubuntu\\home\\u\\a\uF03Fb.txt'
    )
    expect(
      resolveCallerLocalPath('/home/u/proj/../other/a\\b', String.raw`C:\work`, 'Ubuntu')
    ).toBe('\\\\wsl.localhost\\Ubuntu\\home\\u\\other\\a\uF05Cb')
    expect(resolveCallerLocalPath('/home/u/plain file.txt', localhost, 'Ubuntu')).toBe(
      '\\\\wsl.localhost\\Ubuntu\\home\\u\\plain file.txt'
    )
    expect(resolveCallerLocalPath('/mnt/c/work/a\\b.txt', localhost, 'Ubuntu')).toBe(
      'C:\\work\\a\uF05Cb.txt'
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
