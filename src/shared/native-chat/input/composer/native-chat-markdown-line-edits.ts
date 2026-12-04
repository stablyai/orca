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
