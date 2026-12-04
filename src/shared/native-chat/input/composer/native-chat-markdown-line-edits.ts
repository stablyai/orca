import { codeLineBreak, indentCode, markdownCodeBlockAt } from './native-chat-markdown-code-block'
import { indentListItem, listLineBreak } from './native-chat-markdown-list-items'
import type { MarkdownTextChange, MarkdownTextEdit } from './native-chat-markdown-lines'

export type { MarkdownTextChange, MarkdownTextEdit } from './native-chat-markdown-lines'

/** Enter inside a fenced code block: a new line instead of a send. Null outside one. */
export function markdownCodeLineBreakEdit(
  text: string,
  start: number,
  end: number
): MarkdownTextEdit | null {
  const block = markdownCodeBlockAt(text, start)
  return block && codeLineBreak(text, start, end, block)
}

/** Shift+Enter (Return on a phone): a code line's indent or a list's next marker. Null when a bare
 *  line break is right. */
export function markdownLineBreakEdit(
  text: string,
  start: number,
  end: number
): MarkdownTextEdit | null {
  const block = markdownCodeBlockAt(text, start)
  return block ? codeLineBreak(text, start, end, block) : listLineBreak(text, start, end)
}

/** Tab (or Shift+Tab with `outdent`): indents the code lines a selection in one code block covers,
 *  or nests the list item holding the caret. Null leaves Tab to move focus. */
export function markdownIndentEdit(
  text: string,
  start: number,
  end: number,
  outdent: boolean
): MarkdownTextEdit | null {
  const block = markdownCodeBlockAt(text, start)
  if (block) {
    return indentCode(text, start, end, block, outdent)
  }
  return start === end ? indentListItem(text, start, outdent) : null
}

export function applyMarkdownTextEdit(
  text: string,
  changes: readonly MarkdownTextChange[]
): string {
  let result = ''
  let copied = 0
  for (const change of changes.toSorted((a, b) => a.from - b.from)) {
    result += text.slice(copied, change.from) + change.text
    copied = change.to
  }
  return result + text.slice(copied)
}

/** A phone field's Return: the field already holds `after`, `before` plus one newline. Returns the
 *  text Shift+Enter would have made instead, or null when the plain newline stands. The field
 *  reports text before it moves the caret, so `caret` is read first; `caret - 1` covers the other
 *  order. */
export function markdownReturnEdit(
  before: string,
  after: string,
  caret: number
): { text: string; caret: number } | null {
  if (after.length !== before.length + 1) {
    return null
  }
  const at = [caret, caret - 1].find(
    (offset) =>
      offset >= 0 &&
      after[offset] === '\n' &&
      after.endsWith(before.slice(offset)) &&
      after.startsWith(before.slice(0, offset))
  )
  const edit = at === undefined ? null : markdownLineBreakEdit(before, at, at)
  if (!edit) {
    return null
  }
  const text = applyMarkdownTextEdit(before, edit.changes)
  return text === after ? null : { text, caret: edit.selection.end }
}
