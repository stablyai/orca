import { describe, expect, it } from 'vitest'
import { editorTabFileName } from './editor-tab-file-name'

describe('editorTabFileName', () => {
  it('keeps the whole name of a POSIX file with a backslash', () => {
    expect(editorTabFileName('docs\\guide.md', '/repo/docs\\guide.md')).toBe('docs\\guide.md')
    expect(editorTabFileName('src/docs\\guide.md', '/repo/src/docs\\guide.md')).toBe(
      'docs\\guide.md'
    )
  })

  it('splits folders on a backslash in a Windows file path', () => {
    expect(editorTabFileName('docs\\guide.md', 'C:\\repo\\docs\\guide.md')).toBe('guide.md')
    expect(editorTabFileName('docs/guide.md', 'C:\\repo\\docs\\guide.md')).toBe('guide.md')
  })
})
