import { describe, expect, it } from 'vitest'
import { diffFromText, diffFromToolCall } from './native-chat-diff'

const NO_NEWLINE = '\\ No newline at end of file'

describe('diffFromToolCall', () => {
  it('keeps whole-file signs literal between patch sections', () => {
    const lines = diffFromToolCall('apply_patch', {
      changes: [
        { path: 'a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old a\n+new a' },
        { path: 'two\nlines.md', kind: { type: 'add' }, diff: '- Build\n- Test' },
        { path: 'c.md', kind: 'delete', diff: '+ pending' },
        { path: 'd.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new' }
      ]
    })
    expect(lines?.slice(5)).toEqual([
      { kind: 'meta', text: '--- "two\\nlines.md"' },
      { kind: 'meta', text: '+++ "two\\nlines.md"' },
      { kind: 'context', text: '- Build' },
      { kind: 'context', text: '- Test' },
      { kind: 'meta', text: '--- c.md' },
      { kind: 'meta', text: '+++ c.md' },
      { kind: 'context', text: '+ pending' },
      { kind: 'meta', text: '--- d.ts' },
      { kind: 'meta', text: '+++ d.ts' },
      { kind: 'meta', text: '@@ -1 +1 @@' },
      { kind: 'del', text: 'old' },
      { kind: 'add', text: 'new' }
    ])
  })

  it('builds diffs with filePath headers for lowercase edit and write tool calls', () => {
    expect(
      diffFromToolCall('edit', {
        filePath: '/workspace/project/edit.txt',
        oldString: 'before',
        newString: 'approved'
      })
    ).toEqual([
      { kind: 'meta', text: '/workspace/project/edit.txt' },
      { kind: 'del', text: 'before' },
      { kind: 'add', text: 'approved' }
    ])
    expect(
      diffFromToolCall('write', {
        filePath: '/workspace/project/denied.txt',
        content: 'DENY-ME'
      })
    ).toEqual([
      { kind: 'meta', text: '/workspace/project/denied.txt' },
      { kind: 'add', text: 'DENY-ME' }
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
})
