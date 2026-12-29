import { describe, expect, it } from 'vitest'
import { tokenizeCustomCommandTemplate } from './commit-message-prompt'

describe('tokenizeCustomCommandTemplate double-quoted backslashes', () => {
  it('keeps a backslash a shell keeps inside double quotes', () => {
    const result = tokenizeCustomCommandTemplate(
      String.raw`--append-system-prompt "Answer in German.\nKeep it short." --allowedTools "Bash(grep -E '\.tsx?' src)"`
    )
    expect(result).toEqual({
      ok: true,
      tokens: [
        '--append-system-prompt',
        String.raw`Answer in German.\nKeep it short.`,
        '--allowedTools',
        String.raw`Bash(grep -E '\.tsx?' src)`
      ],
      spans: expect.any(Array)
    })
    if (result.ok) {
      expect(result.spans.some((span) => span.divergesFromShell)).toBe(false)
    }
  })

  it('still consumes a backslash before a shell-special character', () => {
    const result = tokenizeCustomCommandTemplate(String.raw`"a\"b\\c\$d"`)
    expect(result.ok && result.tokens).toEqual([String.raw`a"b\c$d`])
  })
})
