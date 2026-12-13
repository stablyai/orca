import { describe, expect, it } from 'vitest'
import { requestsCwdOutsideWorkspaceRoot, resolveTerminalStartupCwd } from './terminal-startup-cwd'

describe('resolveTerminalStartupCwd', () => {
  it.each([
    ['/work/repo', '/work/repo/reports\\2026', '/work/repo/reports\\2026'],
    ['/work\\archive/repo', '../reports', '/work\\archive/reports']
  ])('preserves literal POSIX backslashes with base %s and cwd %s', (root, cwd, expected) => {
    expect(resolveTerminalStartupCwd(root, cwd)).toBe(expected)
  })
})

describe('requestsCwdOutsideWorkspaceRoot', () => {
  it('treats the root of a POSIX workspace containing a backslash as inside', () => {
    expect(requestsCwdOutsideWorkspaceRoot('/work\\archive/repo', '.')).toBe(false)
  })
})
