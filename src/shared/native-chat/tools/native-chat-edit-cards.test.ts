import { describe, expect, it } from 'vitest'
import { nativeChatEditFileCopyText, nativeChatEditFilePatchText } from './native-chat-edit-cards'
import type { NativeChatEditLine } from './native-chat-edit-model'

const row = (kind: NativeChatEditLine['kind'], text: string): NativeChatEditLine => ({
  kind,
  text,
  oldLineNumber: null,
  newLineNumber: null
})

describe('nativeChatEditFileCopyText', () => {
  it('copies post-edit lines without gutter markers and marks hidden gaps', () => {
    const lines = [
      row('context', 'const a = 1'),
      row('del', 'const b = 2'),
      row('add', 'const b = 3'),
      row('gap', ''),
      row('add', 'const c = 4')
    ]
    expect(nativeChatEditFileCopyText(lines)).toBe('const a = 1\nconst b = 3\n…\nconst c = 4')
  })
})

describe('nativeChatEditFilePatchText', () => {
  it('keeps unified patch markers for the diff renderer', () => {
    const lines = [
      row('context', 'const a = 1'),
      row('del', 'const b = 2'),
      row('add', 'const b = 3'),
      row('gap', ''),
      row('add', 'const c = 4')
    ]
    expect(nativeChatEditFilePatchText(lines)).toBe(
      ' const a = 1\n-const b = 2\n+const b = 3\n+const c = 4'
    )
  })
})
