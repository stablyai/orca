import { describe, expect, it } from 'vitest'
import { diffForToolCallRow, diffFromText, diffFromToolCall } from './native-chat-diff'

const NO_NEWLINE = '\\ No newline at end of file'

describe('diffFromToolCall', () => {
  it('shows the single added line in an OpenCode patch', () => {
    // Why: OpenCode's *** Begin Patch format has a bare @@, so a one-line change was dropped as non-diff text.
    const patchText =
      '*** Begin Patch\n*** Update File: .gitignore\n@@\n node_modules/\n+dist/\n*** End Patch'
    expect(diffFromToolCall('apply_patch', { patchText })).toContainEqual({
      kind: 'add',
      text: 'dist/'
    })
  })

  it("shows Copilot's apply_patch sent as a bare patch string", () => {
    // Why: Copilot's pending and denied apply_patch calls carry the patch itself as the input.
    const patch =
      '*** Begin Patch\n*** Update File: .gitignore\n@@\n node_modules/\n+dist/\n*** End Patch'
    expect(diffFromToolCall('apply_patch', patch)).toContainEqual({ kind: 'add', text: 'dist/' })
    expect(diffFromToolCall('apply_patch', 'please add dist/ to .gitignore')).toBeNull()
  })

  it('keeps whole-file signs literal between patch sections', () => {
    const lines = diffFromToolCall('apply_patch', {
      changes: [
        { path: 'a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old a\n+new a' },
        { path: 'two\nlines.md', kind: { type: 'add' }, diff: '- Build\n- Test\n' },
        { path: 'c.md', kind: 'delete', diff: '+ pending' },
        { path: 'd.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new' }
      ]
    })
    expect(lines?.slice(5)).toEqual([
      { kind: 'meta', text: '--- "two\\nlines.md"' },
      { kind: 'meta', text: '+++ "two\\nlines.md"' },
      { kind: 'add', text: '- Build' },
      { kind: 'add', text: '- Test' },
      { kind: 'meta', text: '--- c.md' },
      { kind: 'meta', text: '+++ c.md' },
      { kind: 'del', text: '+ pending' },
      { kind: 'meta', text: '--- d.ts' },
      { kind: 'meta', text: '+++ d.ts' },
      { kind: 'meta', text: '@@ -1 +1 @@' },
      { kind: 'del', text: 'old' },
      { kind: 'add', text: 'new' }
    ])
  })

  it('shows a lowercase edit once: from its input, or from its own Diff row when done', () => {
    const call = (
      name: string,
      state: 'running' | 'completed' | 'failed',
      input: Record<string, unknown>
    ) => ({ type: 'tool-call' as const, name, state, input })
    const edit = { filePath: '/repo/a.txt', oldString: 'before', newString: 'after' }
    const lines = [
      { kind: 'meta', text: '/repo/a.txt' },
      { kind: 'del', text: 'before' },
      { kind: 'add', text: 'after' }
    ]
    expect(diffForToolCallRow(call('edit', 'running', edit), true)).toEqual(lines)
    expect(diffForToolCallRow(call('edit', 'failed', edit), true)).toEqual(lines)
    expect(diffForToolCallRow(call('edit', 'completed', edit), true)).toBeNull()
    // OpenCode 1.x sends no diff of its own for a write.
    const write = { filePath: '/repo/b.txt', content: 'new' }
    expect(diffForToolCallRow(call('write', 'completed', write), false)).toEqual([
      { kind: 'meta', text: '/repo/b.txt' },
      { kind: 'add', text: 'new' }
    ])
    const databaseWrite = { path: 'x.sqlite:table', content: '{"id":1}' }
    expect(diffForToolCallRow(call('write', 'failed', databaseWrite), false)).toBeNull()
  })
})

it('does not truncate a trailing-newline deletion that fits the line cap exactly', () => {
  expect(diffFromToolCall('Edit', { old_string: 'old1\nold2\n', new_string: '' }, 2)).toEqual([
    { kind: 'del', text: 'old1' },
    { kind: 'del', text: 'old2' }
  ])
})

describe('diffFromText', () => {
  const rowsOf = (text: string, maxLines?: number): [string, string][] | undefined =>
    diffFromText(text, maxLines)?.map((line) => [line.kind, line.text])

  it('keeps every line of a trailing-newline diff at the exact cap and truncates only past it', () => {
    expect(rowsOf('@@ -1,2 +1,2 @@\n-a\n+b\n', 3)).toEqual([
      ['meta', '@@ -1,2 +1,2 @@'],
      ['del', 'a'],
      ['add', 'b']
    ])
    expect(rowsOf('@@ -1,3 +1,3 @@\n-a\n+b\n+c\n', 3)).toEqual([
      ['meta', '@@ -1,3 +1,3 @@'],
      ['del', 'a'],
      ['meta', '… diff truncated …']
    ])
  })

  it("shows git's no-newline notes inside hunks as structure, not file lines", () => {
    expect(
      rowsOf(
        `@@ -1,2 +1,2 @@\n a\n-b\n${NO_NEWLINE}\n+c\n${NO_NEWLINE}\n@@ -9 +9 @@\n x\n${NO_NEWLINE}`
      )
    ).toEqual([
      ['meta', '@@ -1,2 +1,2 @@'],
      ['context', 'a'],
      ['del', 'b'],
      ['meta', NO_NEWLINE],
      ['add', 'c'],
      ['meta', NO_NEWLINE],
      ['meta', '@@ -9 +9 @@'],
      ['context', 'x'],
      ['meta', NO_NEWLINE]
    ])
  })
})
