import { expect, it } from 'vitest'
import { applyMarkdownTextEdit, markdownKeyEdit } from './native-chat-markdown-line-edits'

it('closes the numbering gap when an inserted step is cancelled with a second Shift+Enter', () => {
  // Why: the first Shift+Enter renumbered later steps up, but emptying the new step left 1, 3, 4.
  let text = '1. Build\n2. Test\n3. Deploy'
  let caret = '1. Build'.length
  for (let press = 0; press < 2; press++) {
    const edit = markdownKeyEdit(text, caret, caret, 'Enter', true)!
    text = applyMarkdownTextEdit(text, edit)
    caret = edit.selection.end
  }
  expect(text).toBe('1. Build\n\n2. Test\n3. Deploy')
})
