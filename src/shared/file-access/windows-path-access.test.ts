import { describe, expect, it } from 'vitest'
import { wslDistroWindowsPathAccess } from './windows-path-access'

describe('wslDistroWindowsPathAccess', () => {
  it('keeps a trailing space in a Linux folder name across the Windows round trip', () => {
    const access = wslDistroWindowsPathAccess('Ubuntu')
    for (const linuxPath of ['/home/example/report ', '/home/example/report']) {
      const windowsPath = access.toWindows(linuxPath) ?? ''
      expect(windowsPath).toMatch(/report ?$/)
      expect(access.fromWindows(windowsPath)).toBe(linuxPath)
    }
    expect(access.fromWindows(String.raw`\\wsl.localhost\Debian\home\example\report `)).toBeNull()
  })

  it('reads a picked folder named a\\b back as that folder', () => {
    const access = wslDistroWindowsPathAccess('Ubuntu')
    expect(access.fromWindows(access.toWindows('/home/example/a\\b')!)).toBe('/home/example/a\\b')
  })

  it('maps a /mnt drive path to its Windows drive path and keeps distro UNC for Linux paths', () => {
    const access = wslDistroWindowsPathAccess('Ubuntu')
    expect(access.toWindows('/mnt/d/Projects/App')).toBe('D:\\Projects\\App')
    expect(access.toWindows('/home/me/repo/notes.md')).toBe(
      '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo\\notes.md'
    )
  })
})
