import { describe, expect, it } from 'vitest'
import { diffFromText, diffFromToolCall } from './native-chat-diff'

const NO_NEWLINE = '\\ No newline at end of file'

describe('diffFromToolCall', () => {
  it('shows the second file header of a multi-file change as a header, not as changed lines', () => {
    const lines = diffFromToolCall('apply_patch', {
      changes: [
        { path: 'a.ts', diff: '@@ -1 +1 @@\n-old a\n+new a' },
        { path: 'b.ts', diff: '@@ -1 +1 @@\n-old b\n+new b' }
      ]
    })
    expect(lines).toEqual([
      { kind: 'meta', text: '--- a.ts' },
      { kind: 'meta', text: '+++ a.ts' },
      { kind: 'meta', text: '@@ -1 +1 @@' },
      { kind: 'del', text: 'old a' },
      { kind: 'add', text: 'new a' },
      { kind: 'meta', text: '--- b.ts' },
      { kind: 'meta', text: '+++ b.ts' },
      { kind: 'meta', text: '@@ -1 +1 @@' },
      { kind: 'del', text: 'old b' },
      { kind: 'add', text: 'new b' }
    ])
  })

  // Why: Codex sends whole-file bodies raw, so a Markdown bullet is content, not a deletion marker.
  it('keeps bullets in an added file literal instead of reading them as deletions', () => {
    const lines = diffFromToolCall('apply_patch', {
      changes: [
        { path: 'README.md', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-Setup\n+Quick start' },
        { path: 'TODO.md', kind: { type: 'add' }, diff: '- Build\n- Test\n' }
      ]
    })
    expect(lines?.slice(5)).toEqual([
      { kind: 'meta', text: '--- TODO.md' },
      { kind: 'meta', text: '+++ TODO.md' },
      { kind: 'context', text: '- Build' },
      { kind: 'context', text: '- Test' }
    ])
  })

  it('shows the header of an added file with raw content after an update as a header', () => {
    const lines = diffFromToolCall('apply_patch', {
      changes: [
        { path: 'a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old a\n+new a' },
        { path: 'b.ts', kind: { type: 'add' }, diff: 'first line\nsecond line\n' }
      ]
    })
    expect(lines?.slice(5)).toEqual([
      { kind: 'meta', text: '--- b.ts' },
      { kind: 'meta', text: '+++ b.ts' },
      { kind: 'context', text: 'first line' },
      { kind: 'context', text: 'second line' }
    ])
  })

  it('shows both sides of a single edit whose old and new text pass the character budget', () => {
    const lines = diffFromToolCall('Edit', {
      file_path: 'a.ts',
      old_string: 'o'.repeat(40_000),
      new_string: 'n'.repeat(40_000)
    })
    expect(lines).toEqual([
      { kind: 'meta', text: 'a.ts' },
      { kind: 'del', text: 'o'.repeat(32_000) },
      { kind: 'add', text: 'n'.repeat(32_000) },
      { kind: 'meta', text: '… diff truncated …' }
    ])
  })

  it('keeps each side within one budget across every entry of a multi-edit call', () => {
    const edits = Array.from({ length: 50 }, (_, index) => ({
      old_string: `${index}`.padEnd(20_000, 'o'),
      new_string: `${index}`.padEnd(20_000, 'n')
    }))
    const lines = diffFromToolCall('MultiEdit', { file_path: 'a.ts', edits }) ?? []
    const charsOf = (kind: string): number =>
      lines
        .filter((line) => line.kind === kind)
        .reduce((total, line) => total + line.text.length, 0)
    expect(lines.map((line) => line.kind)).toEqual(['meta', 'del', 'add', 'del', 'add', 'meta'])
    expect(lines.at(-1)).toEqual({ kind: 'meta', text: '… diff truncated …' })
    expect(charsOf('del')).toBe(32_000)
    expect(charsOf('add')).toBe(32_000)
  })

  it('stops reading a multi-edit call past the line cap', () => {
    const edits = Array.from({ length: 1000 }, (_, index) => ({
      old_string: `old ${index}`,
      new_string: `new ${index}`
    }))
    const lines = diffFromToolCall('edit_file', { file_path: 'a.ts', edits }, 10)
    expect(lines).toHaveLength(10)
    expect(lines?.at(-2)).toEqual({ kind: 'add', text: 'new 3' })
    expect(lines?.at(-1)?.kind).toBe('meta')
  })

  it('keeps the note that explains a newline-only patch', () => {
    const patch = `diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-last\n${NO_NEWLINE}\n+last\n`
    expect(diffFromToolCall('apply_patch', { patch })?.slice(-3)).toEqual([
      { kind: 'del', text: 'last' },
      { kind: 'meta', text: NO_NEWLINE },
      { kind: 'add', text: 'last' }
    ])
  })
})

describe('diffFromText', () => {
  const rowsOf = (text: string): [string, string][] | undefined =>
    diffFromText(text)?.map((line) => [line.kind, line.text])

  it("shows git's no-newline notes inside hunks as structure, not file lines", () => {
    expect(
      rowsOf(
        `@@ -1,2 +1,2 @@\n a\n-b\n${NO_NEWLINE}\n+c\n${NO_NEWLINE}\n@@ -9 +9 @@\n x\n${NO_NEWLINE}`
      )
    ).toEqual([
      ['meta', '@@ -1,2 +1,2 @@'],
      ['context', ' a'],
      ['del', 'b'],
      ['meta', NO_NEWLINE],
      ['add', 'c'],
      ['meta', NO_NEWLINE],
      ['meta', '@@ -9 +9 @@'],
      ['context', ' x'],
      ['meta', NO_NEWLINE]
    ])
  })

  it('keeps backslash-led prose after a hunk as text', () => {
    expect(rowsOf('@@ -1 +1 @@\n-a\n+b\n\\Users\\me\\a.txt')).toEqual([
      ['meta', '@@ -1 +1 @@'],
      ['del', 'a'],
      ['add', 'b'],
      ['context', '\\Users\\me\\a.txt']
    ])
  })
})
