// A proposed change, line by line, for the desktop and the phone: the words it takes out and puts in,
// inside the lines around them.
import { diffArrays, diffWordsWithSpace } from 'diff'
import type { BotWish, BotWishText } from './bot-wish'

type BotWishTextChangePart = { kind: 'same' | 'old' | 'new'; text: string }

// Fewer equal words than this between two changes read as part of the change.
const KEPT_BETWEEN = 3
const MAX_CHANGED = 256

function changedWords(before: string, after: string): BotWishTextChangePart[] {
  const parts: BotWishTextChangePart[] = []
  let old = ''
  let next = ''
  const flush = (): void => {
    if (old) {
      parts.push({ kind: 'old', text: old })
    }
    if (next) {
      parts.push({ kind: 'new', text: next })
    }
    old = ''
    next = ''
  }
  const changes = diffWordsWithSpace(before, after, { maxEditLength: MAX_CHANGED }) ?? [
    { removed: true, added: false, value: before },
    { removed: false, added: true, value: after }
  ]
  changes.forEach(({ added, removed, value }, index) => {
    const last = index === changes.length - 1
    const words = value.split(/\s+/).filter(Boolean).length
    if (removed) {
      old += value
    } else if (added) {
      next += value
    } else if (
      index > 0 &&
      // A full stop both ends share goes with each of them.
      (last ? old && next && !/[\p{L}\p{N}]/u.test(value) : words < KEPT_BETWEEN)
    ) {
      old += value
      next += value
    } else {
      flush()
      parts.push({ kind: 'same', text: value })
    }
  })
  flush()
  return parts
}

export type BotWishTextChangeLine = {
  changed: boolean
  parts: BotWishTextChangePart[]
  /** The line as it was stands above already. */
  onlyNew?: boolean
}

/** One row of a diff: a line as it was, as it becomes, or unchanged. `strong`: the words that differ. */
export type BotChangedRow = {
  kind: 'same' | 'old' | 'new'
  parts: { text: string; strong?: boolean }[]
}

/** A changed line as it was, then as it becomes; a line gone or new has the one row, all of it plain. */
export function botChangedRows({
  changed,
  parts,
  onlyNew
}: BotWishTextChangeLine): BotChangedRow[] {
  if (!changed || parts.length === 1) {
    return [{ kind: parts[0]?.kind ?? 'same', parts: parts.map(({ text }) => ({ text })) }]
  }
  return (onlyNew ? (['new'] as const) : (['old', 'new'] as const)).map((side) => ({
    kind: side,
    parts: parts.flatMap(({ kind, text }) =>
      kind === 'same' || kind === side ? [{ text, strong: kind === side }] : []
    )
  }))
}

function linesOf(text: string, file: BotWish['file']): string[] {
  const lines = text ? text.replace(/\r?\n$/, '').split(/\r?\n/) : []
  // Every memory is a list line: its dash says nothing.
  return file === 'memory' ? lines.map((line) => line.replace(/^\s*[-*]\s+/, '')) : lines
}
const wordsOf = (line: string): string[] => line.toLowerCase().match(/[\p{L}\p{N}#]+/gu) ?? []

/** Whether two lines are one line reworded, not one gone and another new. */
function reworded(old: string[], next: ReadonlySet<string>): boolean {
  const longer = Math.max(old.length, next.size)
  return longer > 0 && old.filter((word) => next.has(word)).length * 2 >= longer
}

/** A line gone or new is marked whole, a reworded one by its words. `named`: what stands for a change too
 *  long to compare. */
export function botWishTextChange(
  { before, after }: BotWishText,
  file: BotWish['file'],
  named: BotWishText
): BotWishTextChangeLine[] {
  const all: BotWishTextChangeLine[] = []
  let gone: { line: string; words: string[] }[] = []
  const whole = (kind: 'old' | 'new', text: string) =>
    all.push({ changed: true, parts: [{ kind, text }] })
  const flush = (): void => {
    gone.forEach(({ line }) => whole('old', line))
    gone = []
  }
  const hunks = diffArrays(linesOf(before, file), linesOf(after, file), {
    maxEditLength: MAX_CHANGED
  })
  if (!hunks) {
    linesOf(named.before, file).forEach((line) => whole('old', line))
    linesOf(named.after, file).forEach((line) => whole('new', line))
    return all
  }
  for (const hunk of hunks) {
    if (hunk.removed) {
      gone = hunk.value.map((line) => ({ line, words: wordsOf(line) }))
    } else if (hunk.added) {
      const came = hunk.value.map((line) => ({ line, words: new Set(wordsOf(line)) }))
      let from = 0
      const pairs = came.map(({ words }) => {
        const at = gone.findIndex((old, index) => index >= from && reworded(old.words, words))
        from = at === -1 ? from : at + 1
        return at
      })
      let shown = 0
      came.forEach(({ line }, index) => {
        // What goes stands before what comes.
        const until = pairs.slice(index).find((at) => at !== -1) ?? gone.length
        gone.slice(shown, until).forEach((old) => whole('old', old.line))
        shown = Math.max(shown, until)
        if (pairs[index] === -1) {
          whole('new', line)
        } else {
          all.push({ changed: true, parts: changedWords(gone[until]!.line, line) })
          shown = until + 1
        }
      })
      gone = gone.slice(shown)
      flush()
    } else {
      flush()
      hunk.value.forEach((text) => all.push({ changed: false, parts: [{ kind: 'same', text }] }))
    }
  }
  flush()
  return all
}

/** Unchanged lines past the one beside each change are hidden, two or more at a time. */
export function botWishTextChangeRows(
  all: readonly BotWishTextChangeLine[]
): (BotWishTextChangeLine | { hidden: BotWishTextChangeLine[] })[] {
  // An empty line beside a change helps nobody find it.
  const near = (index: number) =>
    all[index]!.changed ||
    (all[index]!.parts.some(({ text }) => text.trim()) &&
      [-1, 1].some((step) => all[index + step]?.changed))
  const rows: ReturnType<typeof botWishTextChangeRows> = []
  for (let at = 0; at < all.length;) {
    let end = at
    while (end < all.length && !near(end)) {
      end += 1
    }
    if (end - at > 1) {
      rows.push({ hidden: all.slice(at, end) })
      at = end
    } else {
      rows.push(all[at]!)
      at += 1
    }
  }
  return rows
}
