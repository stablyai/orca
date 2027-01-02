import { describe, expect, it } from 'vitest'
import { formatImageDropPasteText } from '../../terminal/input/image-path-paste'
import { shellEscapePath } from './shell-path-quoting'

describe('shellEscapePath security boundaries', () => {
  it('avoids fish backslash-quote breakout on POSIX and git-bash paths', () => {
    const escaped = shellEscapePath("notes\\';echo INJECTED;#.txt", 'posix')
    expect(escaped).not.toContain("\\'")
    expect(escaped).toBe(`'notes'"\\\\""'"';echo INJECTED;#.txt'`)
    const gitBash = shellEscapePath('C:\\repo\\dir\\', 'git-bash')
    expect(gitBash).not.toMatch(/\\'$/)
  })

  it('escapes PowerShell subexpressions and typographic quotes on windows-remote', () => {
    const subexpr = shellEscapePath('C:\\repo\\x$(calc).txt', 'windows-remote')
    expect(subexpr).toContain('`$')
    const smart = shellEscapePath('C:\\repo\\a”; calc; “.txt', 'windows-remote')
    expect(smart).toContain('`\u201d')
  })

  it('does not leave leading @ bare on Windows shells and rejects smart quotes in raw image drops', () => {
    expect(shellEscapePath('@ops', 'windows-remote')).toBe('"@ops"')
    expect(formatImageDropPasteText('@ops.png', 'windows-remote')).toBe('"@ops.png"')
    expect(formatImageDropPasteText('C:\\repo\\a”.png', 'windows-remote')).toContain('`\u201d')
    expect(formatImageDropPasteText('C:\\Users\\me\\shot.png', 'windows-remote')).toBe(
      'C:\\Users\\me\\shot.png'
    )
  })
})
