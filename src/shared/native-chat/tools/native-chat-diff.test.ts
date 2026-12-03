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
})
