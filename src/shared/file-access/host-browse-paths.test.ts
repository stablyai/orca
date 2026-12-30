import { describe, expect, it } from 'vitest'
import { joinHostBrowsePath, parentHostBrowsePath, splitBrowsePath } from './host-browse-paths'

describe('Windows host browse paths', () => {
  it('keeps UNC roots and separators while navigating', () => {
    expect(splitBrowsePath('\\\\server\\share\\folder', 'win32')).toEqual({
      kind: 'drive',
      driveRoot: '\\\\server\\share\\',
      segments: ['folder']
    })
    expect(joinHostBrowsePath('\\\\server\\share\\folder', 'child', 'win32')).toBe(
      '\\\\server\\share\\folder\\child'
    )
    expect(parentHostBrowsePath('\\\\server\\share\\folder', 'win32')).toBe('\\\\server\\share\\')
    expect(parentHostBrowsePath('\\\\server\\share\\', 'win32')).toBe('/')
  })

  it('keeps the forward slashes SSH hosts report', () => {
    expect(splitBrowsePath('//server/share/a/b', 'win32')).toEqual({
      kind: 'drive',
      driveRoot: '//server/share/',
      segments: ['a', 'b']
    })
    expect(parentHostBrowsePath('//server/share/a', 'win32')).toBe('//server/share/')
    expect(parentHostBrowsePath('//server/share', 'win32')).toBe('/')
  })
})
