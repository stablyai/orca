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
    if (old && next && !/\s$/.test(old)) {
      parts.push({ kind: 'same', text: ' ' })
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

export type BotWishTextChangeLine = { changed: boolean; parts: BotWishTextChangePart[] }

function linesOf(text: string, file: BotWish['file']): string[] {
  const lines = text ? text.replace(/\r?\n$/, '').split(/\r?\n/) : []
  // Every memory is a list line: its dash says nothing.
  return file === 'memory' ? lines.map((line) => line.replace(/^\s*[-*]\s+/, '')) : lines
}
const wordsOf = (line: string): string[] => line.toLowerCase().match(/[\p{L}\p{N}#]+/gu) ?? []

/** Whether two lines are one line reworded, not one gone and another new. */
function reworded(before: string, after: string): boolean {
  const old = wordsOf(before)
  const next = new Set(wordsOf(after))
  return old.filter((word) => next.has(word)).length * 2 >= Math.max(old.length, next.size)
}

/** A line gone or new is marked whole, a reworded one by its words. `named`: what stands for a change too
 *  long to compare. */
export function botWishTextChange(
  { before, after }: BotWishText,
  file: BotWish['file'],
  named: BotWishText
): BotWishTextChangeLine[] {
  const all: BotWishTextChangeLine[] = []
  let gone: string[] = []
  const whole = (kind: 'old' | 'new', text: string) =>
    all.push({ changed: true, parts: [{ kind, text }] })
  const flush = (): void => {
    gone.forEach((line) => whole('old', line))
    gone = []
  }
  const hunks = diffArrays(linesOf(before, file), linesOf(after, file), {
    maxEditLength: MAX_CHANGED
  }) ?? [
    { removed: true, added: false, value: linesOf(named.before, file) },
    { removed: false, added: true, value: linesOf(named.after, file) }
  ]
  for (const hunk of hunks) {
    if (hunk.removed) {
      gone = hunk.value
    } else if (hunk.added) {
      for (const line of hunk.value) {
        const at = gone.findIndex((old) => reworded(old, line))
        if (at === -1) {
          whole('new', line)
          continue
        }
        gone.slice(0, at).forEach((old) => whole('old', old))
        all.push({ changed: true, parts: changedWords(gone[at]!, line) })
        gone = gone.slice(at + 1)
      }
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
  const near = (index: number) => [-1, 0, 1].some((step) => all[index + step]?.changed)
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
