import { describe, expect, it } from 'vitest'
import { applyMarkdownTextEdit, markdownKeyEdit } from './native-chat-markdown-line-edits'
import { parsedStructure } from './native-chat-markdown-tree'

// `^` marks the caret, since `|` is the table's own delimiter; null means the key keeps its default.
function lineBreak(marked: string): string | null {
  const caret = marked.indexOf('^')
  const text = marked.replace('^', '')
  const edit = markdownKeyEdit(text, caret, caret, 'Enter', true, parsedStructure)
  if (!edit) {
    return null
  }
  const next = applyMarkdownTextEdit(text, edit)
  return `${next.slice(0, edit.selection.end)}^${next.slice(edit.selection.end)}`
}

describe('Shift+Enter on a markdown table', () => {
  it('gives a lone header its separator and a first body row', () => {
    expect(lineBreak('| a | b |^')).toBe('| a | b |\n| --- | --- |\n| ^ |  |')
    expect(lineBreak('intro\n\n  | a |^  ')).toBe('intro\n\n  | a |\n  | --- |\n  | ^ |')
    expect(lineBreak('| a \\| b |^')).toBe('| a \\| b |\n| --- |\n| ^ |')
  })

  it('adds a row under the separator and under a body row', () => {
    expect(lineBreak('| a |\n| --- |^')).toBe('| a |\n| --- |\n| ^ |')
    expect(lineBreak('| a |\n| --- |\n| 1 |^\n| 2 |')).toBe('| a |\n| --- |\n| 1 |\n| ^ |\n| 2 |')
    expect(lineBreak('intro\n| a |\n| - |\n| 1 |^')).toBe('intro\n| a |\n| - |\n| 1 |\n| ^ |')
    // One column's delimiter row needs no pipe when it has a colon.
    expect(lineBreak('| a |\n:-:\n| x |^')).toBe('| a |\n:-:\n| x |\n| ^ |')
  })

  it('ends the table on an empty last row, past a blank line', () => {
    expect(lineBreak('| a | b |\n| --- | --- |\n| 1 | 2 |\n| ^ |  |')).toBe(
      '| a | b |\n| --- | --- |\n| 1 | 2 |\n\n^'
    )
    expect(lineBreak('- x\n\n  | a |\n  | --- |\n  |  |^')).toBe('- x\n\n  | a |\n  | --- |\n\n  ^')
    // A lone tag cannot break into a paragraph, but it ends a table.
    expect(lineBreak('| a |\n| --- |\n|  |^\n<custom>')).toBe('| a |\n| --- |\n\n^\n<custom>')
    // With rows below it, an empty row is still inside the table.
    expect(lineBreak('| a |\n| --- |\n|  |^\n| 2 |')).toBe('| a |\n| --- |\n|  |\n| ^ |\n| 2 |')
  })

  it('continues a table quoted with a tab after each marker', () => {
    expect(lineBreak('>\t| a |\n>\t| --- |\n>\t| x |^')).toBe(
      '>\t| a |\n>\t| --- |\n>\t| x |\n>\t| ^ |'
    )
    // After `> `, a tab reaches only two columns, so the rows are no code.
    expect(lineBreak('> \t| a |\n> \t| --- |\n> \t| x |^')).toBe(
      '> \t| a |\n> \t| --- |\n> \t| x |\n> \t| ^ |'
    )
    // A tab across the item's text column leaves the columns past it as indent.
    expect(lineBreak('- | h |\n\t| --- |\n\t| x |^')).toBe('- | h |\n\t| --- |\n\t| x |\n    | ^ |')
    // A lazy line above holds the quote together; its table still ends.
    expect(lineBreak('> a\nlazy\n> | h |\n> | --- |\n> | |^')).toBe(
      '> a\nlazy\n> | h |\n> | --- |\n> \n> ^'
    )
  })

  it('ends a table at a bare list marker', () => {
    expect(lineBreak('| h |\n| --- |\n-^')).toBeNull()
  })

  it('reads a no-break space as cell text, so that row is not empty', () => {
    expect(lineBreak('| a |\n| --- |\n|   |^')).toBe('| a |\n| --- |\n|   |\n| ^ |')
  })

  it('makes no table under pipe rows whose delimiter row does not match', () => {
    expect(lineBreak('| a | b |\n| --- |^')).toBeNull()
    expect(lineBreak('| a |\n| b |^')).toBeNull()
  })

  it('adds no table syntax to quoted code: a tab-indented line, or a span a lazy line holds', () => {
    expect(lineBreak('>\t  | a |^')).toBe('>\t  | a |\n> ^')
    // A new quote line inside the span would change its text, so the key keeps its default.
    expect(lineBreak('> `alpha\nlazy\n> | x |^\n> omega`')).toBeNull()
  })

  it('continues a quoted table, and bounds HTML blocks as CommonMark does', () => {
    expect(lineBreak('> | a |\n> | --- |\n> | x |^')).toBe('> | a |\n> | --- |\n> | x |\n> | ^ |')
    // A tag with text after it is no HTML block; a comment runs over blank lines.
    expect(lineBreak('<span>hi</span>\n| a |\n| --- |\n| x |^')).toBe(
      '<span>hi</span>\n| a |\n| --- |\n| x |\n| ^ |'
    )
    expect(lineBreak('<!--\n\n| a |\n| --- |\n| x |^')).toBeNull()
    expect(lineBreak('<!-- c -->\n| a |\n| --- |^')).toBe('<!-- c -->\n| a |\n| --- |\n| ^ |')
    // HTML under an empty row ends the table there.
    expect(lineBreak('| a |\n| --- |\n|  |^\n<div>keep</div>')).toBe(
      '| a |\n| --- |\n\n^\n<div>keep</div>'
    )
  })

  it('continues a table inside a list item, at any depth', () => {
    expect(lineBreak('1. | a | b |\n   | --- | --- |\n   | x |^')).toBe(
      '1. | a | b |\n   | --- | --- |\n   | x |\n   | ^ |  |'
    )
    expect(lineBreak('- item\n\n  - item\n\n    | a |\n    | --- |\n    | x |^')).toBe(
      '- item\n\n  - item\n\n    | a |\n    | --- |\n    | x |\n    | ^ |'
    )
    // A quote inside the item holds the table, header line included.
    expect(lineBreak('- > | a |\n  > | --- |\n  > x^')).toBe(
      '- > | a |\n  > | --- |\n  > x\n  > | ^ |'
    )
    // `2.` under a paragraph is text, so the indented rows below are code.
    expect(lineBreak('intro\n2. release\n\n    | a |\n    | --- |\n    | x |^')).toBeNull()
    // A quote in an item goes on, and ends, inside the item.
    expect(lineBreak('- > quote^')).toBe('- > quote\n  > ^')
    expect(lineBreak('- item\n\n  > ^')).toBe('- item\n\n  ^')
    // HTML opened in the item holds the rows under it.
    expect(lineBreak('- <div>\n  | a |\n  | --- |\n  |  |^')).toBeNull()
  })

  it('leaves lines inside an HTML block as HTML text', () => {
    expect(lineBreak('<!--\n>^\n-->')).toBeNull()
    expect(lineBreak('<!--\n- item^\n-->')).toBeNull()
    expect(lineBreak('> <div>\n> >^\n> </div>')).toBeNull()
    expect(lineBreak('# head\n<custom>\n| a |\n| --- |\n|  |^')).toBeNull()
    // A table is no paragraph, so a lone tag under it opens HTML.
    expect(lineBreak('| a |\n| --- |\n<custom>\n|  |^')).toBeNull()
  })

  it('continues a list after HTML that the list item held, or inline HTML in a paragraph', () => {
    expect(lineBreak('- item\n\n  <div>\n  literal\n- next^')).toBe(
      '- item\n\n  <div>\n  literal\n- next\n- ^'
    )
    expect(lineBreak('a | b\n| --- |\n<custom>\n- item^')).toBe(
      'a | b\n| --- |\n<custom>\n- item\n- ^'
    )
  })

  it('reads list items and code as the parser does around a table', () => {
    // Indented four columns, the list is code, and so are the rows in it.
    expect(lineBreak('    - literal\n\n      | a |\n      | --- |^')).toBeNull()
    // A tab past the item's text makes the rows code too.
    expect(lineBreak('1. item\n\n\t   | a |^')).toBeNull()
    expect(lineBreak('| a |\n| --- |\n2. item\n\n    | b |\n    | --- |^')).toBe(
      '| a |\n| --- |\n2. item\n\n    | b |\n    | --- |\n    | ^ |'
    )
  })

  it('takes the column count from the header, not from a ragged row', () => {
    expect(lineBreak('| a | b | c |\n|---|---|---|\n| 1 |^')).toBe(
      '| a | b | c |\n|---|---|---|\n| 1 |\n| ^ |  |  |'
    )
  })

  it('continues a table written without outer pipes, loose lines included', () => {
    expect(lineBreak('a | b\n--- | :-:\n1 | 2^')).toBe('a | b\n--- | :-:\n1 | 2\n| ^ |  |')
    expect(lineBreak('a | b\n-- | --\nloose^')).toBe('a | b\n-- | --\nloose\n| ^ |  |')
  })

  it('leaves everything that is not a table alone', () => {
    expect(lineBreak('run a | grep b^')).toBeNull()
    expect(lineBreak('a | b | c\n--- | ---^')).toBeNull()
    // A header already over its separator gets a plain newline, as does a split row.
    expect(lineBreak('| a |^\n| --- |')).toBeNull()
    expect(lineBreak('| a^ |')).toBeNull()
    expect(lineBreak('| a |\n^')).toBeNull()
    expect(lineBreak('| a |\n| --- |\n# heading^')).toBeNull()
    expect(lineBreak('| a |\n| --- |\n<div>keep</div>^')).toBeNull()
    expect(lineBreak('<div>\n| a |\n| --- |\n| b |^')).toBeNull()
    // Four columns of indent make indented code, not a table.
    expect(lineBreak('    | a | b |^')).toBeNull()
    expect(lineBreak('```\n| a |\n```\ntext | x^')).toBeNull()
    // Inside a code span that runs over lines, a pipe is code.
    expect(lineBreak('`start\n| a |^\nend`')).toBeNull()
    // A table interrupts that paragraph, so backticks on either side of its header pair with nothing.
    expect(lineBreak('`intro\n| a |\n| --- |\n| x` |^')).toBe(
      '`intro\n| a |\n| --- |\n| x` |\n| ^ |'
    )
  })

  it('keeps a table inside a code block as code', () => {
    expect(lineBreak('```\n| a |^\n```')).toBe('```\n| a |\n^\n```')
  })

  it('leaves plain Enter to send', () => {
    expect(markdownKeyEdit('| a |', 5, 5, 'Enter', false, parsedStructure)).toBeNull()
  })
})
