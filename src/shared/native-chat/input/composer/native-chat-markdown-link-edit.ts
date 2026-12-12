import type { MarkdownTextEdit } from './native-chat-markdown-line-edits'

const URL_LIKE = /^(?:[a-z][a-z0-9+.-]*:\/\/|mailto:|www\.)\S+$/i

export function linkEdit(text: string, from: number, to: number): MarkdownTextEdit {
  const label =
    from === to && text.slice(from - 2, from + 1) === ']()'
      ? /\[([^[\]\n]*)$/.exec(text.slice(0, from - 2))
      : null
  if (label) {
    const open = from - 2 - label[0].length
    const changes = [
      { from: open, to: open + 1, text: '' },
      { from: from - 2, to: from + 1, text: '' }
    ]
    return { changes, selection: { start: open, end: from - 3 } }
  }
  const after = /^\]\((?:[^()\s]|\([^()\s]*\))*\)/.exec(text.slice(to))
  if (from < to && text[from - 1] === '[' && after) {
    const changes = [
      { from: from - 1, to: from, text: '' },
      { from: to, to: to + after[0].length, text: '' }
    ]
    return { changes, selection: { start: from - 1, end: to - 1 } }
  }
  const selected = text.slice(from, to)
  if (selected.includes('\n')) {
    return { changes: [], selection: { start: from, end: to } }
  }
  if (URL_LIKE.test(selected.trim())) {
    return {
      changes: [{ from, to, text: `[](${selected.trim()})` }],
      selection: { start: from + 1, end: from + 1 }
    }
  }
  if (from === to) {
    return { changes: [{ from, to, text: '[]()' }], selection: { start: from + 1, end: from + 1 } }
  }
  const changes = [
    { from, to: from, text: '[' },
    { from: to, to, text: ']()' }
  ]
  return { changes, selection: { start: to + 3, end: to + 3 } }
}
