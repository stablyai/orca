import type { MarkdownStructure } from './native-chat-markdown-structure'
import { indentListItem, itemLines } from './native-chat-markdown-list-items'
import { lineAt, mapOffset, type MarkdownTextChange } from './native-chat-markdown-lines'

/** The text with the sorted changes made. */
export function applyChanges(text: string, changes: readonly MarkdownTextChange[]): string {
  let result = ''
  let copied = 0
  for (const change of changes) {
    result += text.slice(copied, change.from) + change.text
    copied = change.to
  }
  return result + text.slice(copied)
}

/** Tab or Shift+Tab on a list item, kept only when the item stays one: it cannot go into the open
 *  code of the item it would nest under. */
function movedItem(
  text: string,
  caret: number,
  outdent: boolean,
  structure: MarkdownStructure
): MarkdownTextChange[] | null {
  const changes = indentListItem(text, caret, outdent)?.sort((a, b) => a.from - b.from)
  if (!changes) {
    return null
  }
  const next = applyChanges(text, changes)
  const moved = lineAt(next, mapOffset(changes, caret)).start
  // Nor may the move take code below into an item or let it out of one, or lose an item nested
  // under it, as a tab after the marker that widens with it can.
  const literal = structure.literalText
  const same = !literal || literal(next) === literal(text)
  // The same lines open items before and after: a count could match with one lost and one gained.
  const kept = itemLines(next, structure).join() === itemLines(text, structure).join()
  return same && kept && structure.listItemLineStarts(next).has(moved) ? changes : null
}

// A list marker with nothing after it but spaces: an item whose text is still to be typed.
const EMPTY_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]*$/

/** Nests or lifts the list item at the caret. An empty item reads as text until its text is typed,
 *  as `- a\n  -` underlines `a`, so it moves as if it held a character, which is then left out. */
export function nestedItem(
  text: string,
  caret: number,
  outdent: boolean,
  structure: MarkdownStructure
): MarkdownTextChange[] | null {
  const line = lineAt(text, caret)
  const own = text.slice(line.start, line.end)
  const empty = EMPTY_ITEM.test(own)
  // A marker needs a space before its text.
  const typed = empty ? (/[ \t]$/.test(own) ? 'x' : ' x') : ''
  // An empty item ends at a blank line, so the lines past one are not its own to move.
  const ends = empty && /^\n[ \t]*(?:\n|$)/.test(text.slice(line.end))
  const probe = `${text.slice(0, line.end)}${typed}${ends ? '' : text.slice(line.end)}`
  if (!structure.listItemLineStarts(probe).has(line.start)) {
    return null
  }
  const changes = movedItem(probe, caret, outdent, structure)
  if (!empty || !changes) {
    return changes
  }
  // Moved alone, it must still leave the code and HTML below as they were, its text typed.
  const literal = structure.literalText
  const whole = `${text.slice(0, line.end)}${typed}${text.slice(line.end)}`
  if (ends && literal && literal(applyChanges(whole, changes)) !== literal(whole)) {
    return null
  }
  if (changes.some(({ from, to }) => from <= line.end && to > line.end)) {
    return null
  }
  return changes.map((change) =>
    change.from > line.end
      ? { ...change, from: change.from - typed.length, to: change.to - typed.length }
      : change
  )
}
