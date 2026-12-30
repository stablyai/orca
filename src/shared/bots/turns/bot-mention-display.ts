// Maps canonical bot mention tokens (`[Bot: Name](bot:id)` / `(bot-chat:id/chatId)`) to plain
// `@Name` text so plain-text fields display mentions readably and edit each one as a single unit.
import { botMentionLabel, botMentionsAt } from './bot-mention-context'

export type BotMentionDisplaySpan = {
  start: number
  end: number
  shownStart: number
  shownEnd: number
}

export type BotMentionDisplay = {
  text: string
  spans: readonly BotMentionDisplaySpan[]
}

export type BotMentionSelection = {
  start: number
  end: number
}

export function botMentionDisplay(source: string): BotMentionDisplay {
  const spans: BotMentionDisplaySpan[] = []
  let text = ''
  let at = 0
  for (const mention of botMentionsAt(source)) {
    text += source.slice(at, mention.start)
    const shown = botMentionLabel(mention)
    spans.push({
      start: mention.start,
      end: mention.end,
      shownStart: text.length,
      shownEnd: text.length + shown.length
    })
    text += shown
    at = mention.end
  }
  return { text: text + source.slice(at), spans }
}

/** A field offset in the draft; one inside a token lands after it, or before it for the start of a
 *  selection, which so takes the whole token. */
export function draftOffset(display: BotMentionDisplay, shown: number, before = false): number {
  let delta = 0
  for (const span of display.spans) {
    if (shown <= span.shownStart) {
      break
    }
    if (shown < span.shownEnd) {
      return before ? span.start : span.end
    }
    delta = span.end - span.shownEnd
  }
  return shown + delta
}

/** A draft offset in the field; one inside a token lands after it. */
export function shownOffset(display: BotMentionDisplay, offset: number): number {
  let delta = 0
  for (const span of display.spans) {
    if (offset <= span.start) {
      break
    }
    if (offset < span.end) {
      return span.shownEnd
    }
    delta = span.shownEnd - span.end
  }
  return offset + delta
}

/** The draft after the field's text became `shown`, from the selection it had (draft offsets);
 *  `caret` is set when the field's own caret would be wrong, as the draft shows other than typed. */
export function draftAfterFieldEdit(
  source: string,
  display: BotMentionDisplay,
  shown: string,
  selection: BotMentionSelection
): { draft: string; caret: number | null } {
  if (display.spans.length === 0) {
    return { draft: shown, caret: null }
  }
  const edit = draftAfterShownEdit(source, display, shown, {
    start: shownOffset(display, selection.start),
    end: shownOffset(display, selection.end)
  })
  return botMentionDisplay(edit.draft).text === shown ? { ...edit, caret: null } : edit
}

/** Which part of `prev` became which part of `next`: what the selection says when the texts agree
 *  with it (typing, a backspace, a forward delete), else the shortest difference. */
function editedRange(prev: string, next: string, { start, end }: BotMentionSelection) {
  const grew = next.length - prev.length
  const tail = (to: number) => next.length - (prev.length - to)
  const fits = ([from, to]: readonly [number, number]) =>
    from >= 0 &&
    from <= to &&
    to <= prev.length &&
    tail(to) >= from &&
    prev.slice(0, from) === next.slice(0, from) &&
    prev.slice(to) === next.slice(tail(to))
  const said: (readonly [number, number])[] =
    start !== end
      ? [[start, end]]
      : grew > 0
        ? [[start, start]]
        : [
            [start + grew, start],
            [start, start - grew]
          ]
  const found = said.find(fits)
  if (found) {
    return { from: found[0], to: found[1] }
  }
  const shortest = Math.min(prev.length, next.length)
  let from = 0
  while (from < shortest && prev[from] === next[from]) {
    from += 1
  }
  let same = 0
  while (same < shortest - from && prev[prev.length - 1 - same] === next[next.length - 1 - same]) {
    same += 1
  }
  return { from, to: prev.length - same }
}

/** The draft after the field's text went from `display.text` to `next`: typing inside a token goes
 *  after it, and an edit over any of it removes it whole. */
export function draftAfterShownEdit(
  source: string,
  display: BotMentionDisplay,
  next: string,
  selection: BotMentionSelection
): { draft: string; caret: number } {
  const prev = display.text
  let { from, to } = editedRange(prev, next, selection)
  const inserted = next.slice(from, next.length - (prev.length - to))
  for (const span of display.spans) {
    if (from === to) {
      if (span.shownStart < from && from < span.shownEnd) {
        from = to = span.shownEnd
      }
    } else if (span.shownStart < to && span.shownEnd > from) {
      from = Math.min(from, span.shownStart)
      to = Math.max(to, span.shownEnd)
    }
  }
  const head = source.slice(0, draftOffset(display, from)) + inserted
  return { draft: head + source.slice(draftOffset(display, to)), caret: head.length }
}
