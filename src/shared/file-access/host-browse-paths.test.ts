import { describe, expect, it } from 'vitest'
import { joinHostBrowsePath, parentHostBrowsePath } from './host-browse-paths'

describe('UNC paths', () => {
  it('stops at the share root when walking up', () => {
    expect(parentHostBrowsePath('\\\\wsl.localhost\\Ubuntu\\home\\allen', 'win32')).toBe(
      '\\\\wsl.localhost\\Ubuntu\\home'
    )
    expect(parentHostBrowsePath('\\\\wsl.localhost\\Ubuntu\\home', 'win32')).toBe(
      '\\\\wsl.localhost\\Ubuntu\\'
    )
    expect(parentHostBrowsePath('\\\\wsl.localhost\\Ubuntu\\', 'win32')).toBe(
      '\\\\wsl.localhost\\Ubuntu\\'
    )
    expect(parentHostBrowsePath('\\\\server\\share', 'win32')).toBe('\\\\server\\share')
    expect(parentHostBrowsePath('\\\\server\\share\\', 'win32')).toBe('\\\\server\\share\\')
    expect(parentHostBrowsePath('//server/share', 'win32')).toBe('//server/share')
    expect(parentHostBrowsePath('\\\\?\\UNC\\server\\share', 'win32')).toBe(
      '\\\\?\\UNC\\server\\share'
    )
    expect(parentHostBrowsePath('\\\\?\\UNC\\server\\share\\dir', 'win32')).toBe(
      '\\\\?\\UNC\\server\\share\\'
    )
    expect(parentHostBrowsePath('\\\\?\\C:\\Users\\allen', 'win32')).toBe('\\\\?\\C:\\Users')
    expect(parentHostBrowsePath('\\\\?\\C:\\', 'win32')).toBe('\\\\?\\C:\\')
    expect(parentHostBrowsePath('\\\\?\\C:', 'win32')).toBe('\\\\?\\C:')
  })

  it('joins below a UNC root with a backslash', () => {
    expect(joinHostBrowsePath('\\\\wsl.localhost\\Ubuntu\\', 'home', 'win32')).toBe(
      '\\\\wsl.localhost\\Ubuntu\\home'
    )
    expect(joinHostBrowsePath('\\\\server\\share\\dir', 'x', 'win32')).toBe(
      '\\\\server\\share\\dir\\x'
    )
  })

  it('treats SSH-Windows forward-slash drive paths as drives, not POSIX or UNC', () => {
    expect(parentHostBrowsePath('C:/Users/allen/codes', 'win32')).toBe('C:\\Users\\allen')
    expect(parentHostBrowsePath('C:/', 'win32')).toBe('/')
    expect(parentHostBrowsePath('//server/share/dir', 'posix')).toBe('//server/share')
  })
})
