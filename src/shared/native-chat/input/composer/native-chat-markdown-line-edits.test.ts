import { describe, expect, it } from 'vitest'
import {
  applyMarkdownTextEdit,
  markdownCodeLineBreakEdit,
  markdownIndentEdit,
  markdownLineBreakEdit,
  markdownReturnEdit,
  type MarkdownTextEdit
} from './native-chat-markdown-line-edits'

// `«` and `»` mark a selection, `|` a caret; the result is written the same way, or null.
function run(
  marked: string,
  edit: (text: string, start: number, end: number) => MarkdownTextEdit | null
): string | null {
  const caret = marked.indexOf('|')
  const start = caret === -1 ? marked.indexOf('«') : caret
  const end = caret === -1 ? marked.indexOf('»') - 1 : caret
  const text = marked.replace(/[|«»]/g, '')
  const result = edit(text, start, end)
  if (!result) {
    return null
  }
  const next = applyMarkdownTextEdit(text, result.changes)
  const { start: from, end: to } = result.selection
  return from === to
    ? `${next.slice(0, from)}|${next.slice(from)}`
    : `${next.slice(0, from)}«${next.slice(from, to)}»${next.slice(to)}`
}

const enter = (marked: string) => run(marked, markdownCodeLineBreakEdit)
const lineBreak = (marked: string) => run(marked, markdownLineBreakEdit)
const tab = (marked: string) => run(marked, (t, s, e) => markdownIndentEdit(t, s, e, false))
const shiftTab = (marked: string) => run(marked, (t, s, e) => markdownIndentEdit(t, s, e, true))

describe('markdown line edits', () => {
  it('reads a phone Return as Shift+Enter, from either caret order', () => {
    expect(markdownReturnEdit('- a', '- a\n', 3)).toEqual({ text: '- a\n- ', caret: 6 })
    expect(markdownReturnEdit('- a', '- a\n', 4)).toEqual({ text: '- a\n- ', caret: 6 })
    expect(markdownReturnEdit('```\nx\n\n', '```\nx\n\n\n', 8)).toEqual({
      text: '```\nx\n```\n',
      caret: 10
    })
    expect(markdownReturnEdit('a', 'a\n', 1)).toBeNull()
    expect(markdownReturnEdit('- a', '- ab', 3)).toBeNull()
  })

  it('keeps Enter inside a fenced code block, with the line indent', () => {
    expect(enter('```ts|')).toBe('```ts\n|')
    expect(enter('\n```ts|')).toBe('\n```ts\n|')
    expect(enter('```\nif (x) {|')).toBe('```\nif (x) {\n|')
    expect(enter('```\n  return 1|\n```')).toBe('```\n  return 1\n  |\n```')
    expect(enter('~~~~\na\n```|')).toBe('~~~~\na\n```\n|')
    expect(enter('  - item\n  ```\n  code|')).toBe('  - item\n  ```\n  code\n  |')
    // A closing fence has ended the block, so Enter sends from it.
    expect(enter('```\na\n```|')).toBeNull()
    expect(enter('```\na\n```\nsend me|')).toBeNull()
    expect(enter('run ```ls``` now|')).toBeNull()
    expect(enter('- item|')).toBeNull()
  })

  it('leaves an unclosed block on two blank lines, closing its fence', () => {
    expect(enter('```py\nx = 1\n\n|')).toBe('```py\nx = 1\n```\n|')
    expect(enter('  ````\nx\n\n  |')).toBe('  ````\nx\n  ````\n|')
    expect(enter('```\nx\n\n|\n```')).toBe('```\nx\n\n\n|\n```')
  })

  it('continues lists and ends them on an empty item', () => {
    expect(lineBreak('- one|')).toBe('- one\n- |')
    expect(lineBreak('* one|')).toBe('* one\n* |')
    expect(lineBreak('- [x] done|')).toBe('- [x] done\n- [ ] |')
    expect(lineBreak('1. a|\n2. b\n3. c')).toBe('1. a\n2. |\n3. b\n4. c')
    expect(lineBreak('09) a|')).toBe('09) a\n10) |')
    expect(lineBreak('- one\n- |')).toBe('- one\n|')
    expect(lineBreak('1. a\n   - b\n   - |\n2. c')).toBe('1. a\n   - b\n2. |\n3. c')
    // Numbers inside a code sample under the list are text.
    expect(lineBreak('1. a|\n  ~~~\n2. text\n  ~~~')).toBe('1. a\n2. |\n  ~~~\n2. text\n  ~~~')
    expect(lineBreak('-|')).toBeNull()
    expect(lineBreak('|- one')).toBeNull()
    expect(lineBreak('plain|')).toBeNull()
  })

  it('renumbers through loose lists and nested code, moving what is nested', () => {
    expect(lineBreak('1. a|\n2. b\n\n3. c')).toBe('1. a\n2. |\n3. b\n\n4. c')
    expect(lineBreak('8. h|\n9. i\n   - sub')).toBe('8. h\n9. |\n10. i\n    - sub')
    expect(lineBreak('1. a|\n2. b\n   ```\n   3. code\n   ```\n3. c')).toBe(
      '1. a\n2. |\n3. b\n   ```\n   3. code\n   ```\n4. c'
    )
  })

  it('nests and unnests list items with Tab and Shift+Tab', () => {
    expect(tab('- a\n- b|')).toBe('- a\n  - b|')
    expect(tab('- a\n- b|\n  - c\n- d')).toBe('- a\n  - b|\n    - c\n- d')
    expect(shiftTab('- a\n  - b|\n    - c')).toBe('- a\n- b|\n  - c')
    expect(shiftTab('- a\n  - b|\n\t- c')).toBe('- a\n- b|\n  - c')
    expect(tab('- a\n- b|\n  body\n\n  more\n- c')).toBe('- a\n  - b|\n    body\n\n    more\n- c')
    expect(shiftTab('1. p\n   1. a|\n   2. b')).toBe('1. p\n2. a|\n   1. b')
    expect(tab('- first|')).toBeNull()
    expect(tab('1. a\n2. b|\n3. c')).toBe('1. a\n   1. b|\n2. c')
    expect(tab('- a\n  - b\n- c|')).toBe('- a\n  - b\n  - c|')
    expect(shiftTab('1. a\n   1. b|\n2. c')).toBe('1. a\n2. b|\n3. c')
    expect(shiftTab('- a|')).toBeNull()
    expect(tab('plain|')).toBeNull()
  })

  it('indents the code lines a selection covers', () => {
    expect(tab('```\na|\n```')).toBe('```\na  |\n```')
    expect(tab('```\n«a\nb»\n```')).toBe('```\n  «a\n  b»\n```')
    expect(shiftTab('```\n  «a\n\tb»\n```')).toBe('```\n«a\nb»\n```')
    expect(tab('```\n«a\nb\n»```')).toBe('```\n  «a\n  b\n»```')
    expect(shiftTab('```\nflat|\n```')).toBeNull()
    expect(tab('«```\na»')).toBeNull()
  })
})
