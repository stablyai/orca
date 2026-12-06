import { describe, expect, it } from 'vitest'
import { diffFromToolCall } from './native-chat-diff'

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
})
