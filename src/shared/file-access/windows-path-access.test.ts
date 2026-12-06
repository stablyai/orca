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
})
