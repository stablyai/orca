import { codeLineBreak, indentCode, markdownCodeBlockAt } from './native-chat-markdown-code-block'
import { indentListItem, listLineBreak } from './native-chat-markdown-list-items'
import type { MarkdownTextEdit } from './native-chat-markdown-lines'

export type { MarkdownTextChange, MarkdownTextEdit } from './native-chat-markdown-lines'

/** Enter in a code block, or Shift+Enter (Return on a phone) anywhere: what goes in instead of a
 *  bare line break. Null when a bare line break is right. */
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

export function applyMarkdownTextEdit(text: string, edit: MarkdownTextEdit): string {
  let result = text
  for (const change of edit.changes.toSorted((a, b) => b.from - a.from)) {
    result = result.slice(0, change.from) + change.text + result.slice(change.to)
  }
  return result
}
