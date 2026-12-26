import { describe, expect, it } from 'vitest'
import {
  COMMAND_HOVER_MAX_CHARS,
  COMMAND_HOVER_MAX_LINES,
  summarizeCommandHoverPreview
} from './native-chat-command-hover-preview'

describe('summarizeCommandHoverPreview', () => {
  it('returns null for empty or whitespace-only commands', () => {
    expect(summarizeCommandHoverPreview(null)).toBeNull()
    expect(summarizeCommandHoverPreview(undefined)).toBeNull()
    expect(summarizeCommandHoverPreview('   \n\t  ')).toBeNull()
  })

  it('keeps short single-line and compact multiline commands untruncated', () => {
    expect(summarizeCommandHoverPreview('pnpm test --run')).toEqual({
      text: 'pnpm test --run',
      truncated: false
    })

    expect(summarizeCommandHoverPreview('git status\r\ngit diff --stat\r\n')).toEqual({
      text: 'git status\ngit diff --stat',
      truncated: false
    })
  })

  it('clips commands with more than 4 lines and appends an ellipsis', () => {
    const multiline = ['echo line1', 'echo line2', 'echo line3', 'echo line4', 'echo line5'].join(
      '\n'
    )
    const preview = summarizeCommandHoverPreview(multiline)
    expect(preview).not.toBeNull()
    expect(preview?.truncated).toBe(true)
    expect(preview?.text.split('\n')).toHaveLength(COMMAND_HOVER_MAX_LINES)
    expect(preview?.text).toBe('echo line1\necho line2\necho line3\necho line4…')
  })

  it('caps long single-line orchestration briefs within max char budget with ellipsis', () => {
    const longCommand = `node script.mjs --brief "${'orchestration task details '.repeat(30)}"`
    const preview = summarizeCommandHoverPreview(longCommand)
    expect(preview).not.toBeNull()
    expect(preview?.truncated).toBe(true)
    expect(preview?.text.endsWith('…')).toBe(true)
    expect(preview?.text.length).toBeLessThanOrEqual(COMMAND_HOVER_MAX_CHARS)
  })

  it('trims long trailing whitespace runs without pathological backtracking', () => {
    const command = `printf '${' '.repeat(32000)}x'${' '.repeat(32000)}`
    const preview = summarizeCommandHoverPreview(command)
    expect(preview).not.toBeNull()
    expect(preview?.truncated).toBe(true)
    expect(preview?.text.startsWith("printf '")).toBe(true)
    expect(preview?.text.length).toBeLessThanOrEqual(COMMAND_HOVER_MAX_CHARS)
  })
})
