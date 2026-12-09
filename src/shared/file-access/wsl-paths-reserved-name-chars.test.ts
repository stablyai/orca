import { describe, expect, it } from 'vitest'
import {
  parseWslUncPath,
  toLinuxPath,
  toWindowsWslDrivePath,
  toWindowsWslPath,
  toWindowsWslUncPath,
  wslUncDrivePathToWindows
} from './wsl-paths'

// What `ls` on \\wsl.localhost and on a drvfs folder shows for these Linux names (checked on WSL 2).
describe('Linux names with characters a Windows path cannot hold', () => {
  it('keeps a file named a\\b apart from the nested path a/b', () => {
    expect(toWindowsWslUncPath('/tmp/a\\b', 'Ubuntu')).toBe(
      '\\\\wsl.localhost\\Ubuntu\\tmp\\a\uF05Cb'
    )
    expect(toWindowsWslUncPath('/tmp/a/b', 'Ubuntu')).toBe('\\\\wsl.localhost\\Ubuntu\\tmp\\a\\b')
  })

  it.each([
    ['c:d', 'c\uF03Ad'],
    ['e*f', 'e\uF02Af'],
    ['g?h', 'g\uF03Fh'],
    ['i|j', 'i\uF07Cj'],
    ['k<l', 'k\uF03Cl'],
    ['m>n', 'm\uF03En'],
    ['o"p', 'o\uF022p']
  ])('names %s the way WSL shows it', (linuxName, windowsName) => {
    expect(toWindowsWslUncPath(`/tmp/${linuxName}`, 'Ubuntu')).toBe(
      `\\\\wsl.localhost\\Ubuntu\\tmp\\${windowsName}`
    )
  })

  it('maps drvfs names the same way, from either side', () => {
    expect(toWindowsWslPath('/mnt/c/work/a\\b', 'Ubuntu')).toBe('C:\\work\\a\uF05Cb')
    expect(
      wslUncDrivePathToWindows(toWindowsWslUncPath('/mnt/c/work/a\\b', 'Ubuntu'), 'Ubuntu')
    ).toBe('C:\\work\\a\uF05Cb')
  })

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
  })
})
