import { describe, expect, it } from 'vitest'
import {
  extractTerminalFileLinks,
  isPathInsideWorktree,
  resolveTerminalFileLink
} from './terminal-links'

describe('Windows verbatim (\\\\?\\) paths in terminal output', () => {
  it.each([
    ['  --> \\\\?\\C:\\repo\\src\\main.rs:4:5', '\\\\?\\C:\\repo\\src\\main.rs', 4, 5],
    ['failed to read `\\\\?\\C:\\repo\\Cargo.toml`', '\\\\?\\C:\\repo\\Cargo.toml', null, null],
    ['error: \\\\?\\UNC\\srv\\share\\repo\\a.rs:2', '\\\\?\\UNC\\srv\\share\\repo\\a.rs', 2, null]
  ])('links %s as one path', (line, pathText, lineNo, column) => {
    expect(extractTerminalFileLinks(line, true)).toEqual([
      expect.objectContaining({ pathText, line: lineNo, column })
    ])
  })

  it('opens the file the verbatim path names, not a cwd-relative one', () => {
    const [drive] = extractTerminalFileLinks('--> \\\\?\\C:\\repo\\src\\main.rs:4:5', true)
    expect(resolveTerminalFileLink(drive, 'C:\\repo')?.absolutePath).toBe('C:/repo/src/main.rs')
    const [unc] = extractTerminalFileLinks('\\\\?\\UNC\\srv\\share\\a.rs', true)
    expect(resolveTerminalFileLink(unc, 'C:\\repo')?.absolutePath).toBe('//srv/share/a.rs')
  })

  it('places paths inside a verbatim worktree root', () => {
    expect(isPathInsideWorktree('\\\\srv\\share\\repo\\a.ts', '\\\\?\\UNC\\srv\\share\\repo')).toBe(
      true
    )
  })
})
