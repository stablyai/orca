import { afterEach, describe, expect, it } from 'vitest'
import {
  parseWslUncPath,
  toWindowsWslDrivePath,
  toWindowsWslPath,
  uncRouteKey,
  wslUncDrivePathToWindows
} from './wsl-paths'

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
}

afterEach(() => {
  if (originalPlatform) {
    Object.defineProperty(process, 'platform', originalPlatform)
  }
})

describe('uncRouteKey', () => {
  it('gives the //host/share spelling git prints on Windows its host lane, but not on POSIX', () => {
    setPlatform('win32')
    expect(uncRouteKey('//NAS/share/repo')).toBe('unc:nas')
    expect(uncRouteKey('\\\\nas\\share\\repo')).toBe('unc:nas')
    expect(uncRouteKey('//wsl.localhost/Ubuntu/home/a')).toBe('wsl:ubuntu')

    setPlatform('linux')
    expect(uncRouteKey('//nas/share/repo')).toBeNull()
  })
})

describe('parseWslUncPath', () => {
  it('reads the namespaced UNC spellings of a distro share as the share itself', () => {
    expect(parseWslUncPath('\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\me')).toEqual({
      distro: 'Ubuntu',
      linuxPath: '/home/me'
    })
    expect(parseWslUncPath('\\\\.\\unc\\wsl$\\Debian')).toEqual({
      distro: 'Debian',
      linuxPath: '/'
    })
    expect(parseWslUncPath('\\\\?\\UNC\\server\\share')).toBeNull()
  })
})

describe('WSL /mnt/<drive> traversal above the mount', () => {
  it.each([
    '/mnt/c/..',
    '/mnt/c/../home',
    '/mnt/c/a/../../d/file',
    '/mnt/c/./..',
    '/mnt/c//a/../..'
  ])('keeps %s on the distro UNC path instead of mapping it onto a Windows drive', (linuxPath) => {
    expect(toWindowsWslDrivePath(linuxPath)).toBeNull()
    expect(toWindowsWslPath(linuxPath, 'Ubuntu')).toBe(
      `\\\\wsl.localhost\\Ubuntu${linuxPath.replace(/\//g, '\\')}`
    )
    expect(
      wslUncDrivePathToWindows(
        `\\\\wsl.localhost\\Ubuntu${linuxPath.replace(/\//g, '\\')}`,
        'Ubuntu'
      )
    ).toBeNull()
  })

  it('still maps drive paths whose dot segments stay inside the mount', () => {
    expect(toWindowsWslDrivePath('/mnt/c/a/../b')).toBe('C:\\a\\..\\b')
    expect(toWindowsWslDrivePath('/mnt/c/a/..')).toBe('C:\\a\\..')
    expect(toWindowsWslDrivePath('/mnt/c/a..b')).toBe('C:\\a..b')
    expect(toWindowsWslPath('/mnt/c/Users/me', 'Ubuntu')).toBe('C:\\Users\\me')
    expect(wslUncDrivePathToWindows('\\\\wsl.localhost\\Ubuntu\\mnt\\c\\a\\..\\b', 'Ubuntu')).toBe(
      'C:\\a\\..\\b'
    )
  })
})
