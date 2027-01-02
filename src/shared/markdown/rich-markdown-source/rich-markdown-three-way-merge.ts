import { diffChars, diffWordsWithSpace, wordsWithSpaceDiff, type ChangeObject } from 'diff'
import { mergeLargeHunkWithAnchors } from './rich-markdown-anchor-window-merge'
import { diffWithinBudget, type DiffBudget } from './rich-markdown-diff-budget'
import { mergeEdits, type BaseEdit } from './rich-markdown-edit-merge'

// Isolate edits inside large single-block hunks so word-diff stays sub-millisecond.
const LARGE_HUNK_WINDOW_THRESHOLD = 1024

function commonPrefixSuffixLengths(a: string, b: string): { prefix: number; suffix: number } {
  const minLen = Math.min(a.length, b.length)
  let prefix = 0
  while (prefix < minLen && a.charCodeAt(prefix) === b.charCodeAt(prefix)) {
    prefix += 1
  }
  let suffix = 0
  const maxSuffix = minLen - prefix
  while (
    suffix < maxSuffix &&
    a.charCodeAt(a.length - 1 - suffix) === b.charCodeAt(b.length - 1 - suffix)
  ) {
    suffix += 1
  }
  return { prefix, suffix }
}

function changesToStringEdits(changes: ChangeObject<string>[], offset = 0): BaseEdit<string>[] {
  const edits: BaseEdit<string>[] = []
  let basePos = offset
  let i = 0
  while (i < changes.length) {
    const change = changes[i]
    if (!change.added && !change.removed) {
      basePos += change.value.length
      i += 1
      continue
    }
    const start = basePos
    let removedLen = 0
    let replacement = ''
    while (i < changes.length && (changes[i].added || changes[i].removed)) {
      if (changes[i].removed) {
        removedLen += changes[i].value.length
      } else if (changes[i].added) {
        replacement += changes[i].value
      }
      i += 1
    }
    edits.push({ start, end: start + removedLen, replacement })
    basePos += removedLen
  }
  return edits
}

function applyStringEdits(base: string, edits: BaseEdit<string>[], baseOffset: number): string {
  let out = ''
  let pos = 0
  for (const edit of edits) {
    const relStart = edit.start - baseOffset
    const relEnd = edit.end - baseOffset
    out += base.slice(pos, relStart) + edit.replacement
    pos = relEnd
  }
  return out + base.slice(pos)
}

function mergeStringEdits(
  base: string,
  oursEdits: BaseEdit<string>[],
  theirsEdits: BaseEdit<string>[],
  resolveConflict: (baseSlice: string, oursSlice: string, theirsSlice: string) => string | null
): string | null {
  return mergeEdits<string, string>(oursEdits, theirsEdits, {
    baseLength: base.length,
    isEqual: (a, b) => a === b,
    emitBaseRange: (out, from, to) => {
      out.push(base.slice(from, to))
    },
    emitReplacement: (out, value) => {
      out.push(value)
    },
    sliceBase: (from, to) => base.slice(from, to),
    applyCluster: applyStringEdits,
    toText: (value) => value,
    seqToText: (seq) => seq,
    resolveConflict
  })
}

function trimmedCharEdits(
  base: string,
  target: string,
  budget: DiffBudget
): BaseEdit<string>[] | null {
  if (base === target) {
    return []
  }
  const { prefix, suffix } = commonPrefixSuffixLengths(base, target)
  const midBase = base.slice(prefix, base.length - suffix)
  const midTarget = target.slice(prefix, target.length - suffix)
  if (midBase.length === 0 || midTarget.length === 0) {
    return [{ start: prefix, end: base.length - suffix, replacement: midTarget }]
  }
  const changes = diffWithinBudget(
    budget,
    Math.min(midBase.length, midTarget.length),
    (maxEditLength) => diffChars(midBase, midTarget, { maxEditLength })
  )
  return changes ? changesToStringEdits(changes, prefix) : null
}

function trimmedWordEdits(
  base: string,
  target: string,
  budget: DiffBudget
): BaseEdit<string>[] | null {
  if (base === target) {
    return []
  }
  let { prefix, suffix } = commonPrefixSuffixLengths(base, target)
  while (prefix > 0 && !/\s/.test(base[prefix - 1])) {
    prefix -= 1
  }
  const maxSuffix = Math.min(base.length, target.length) - prefix
  if (suffix > maxSuffix) {
    suffix = maxSuffix
  }
  while (suffix > 0 && !/\s/.test(base[base.length - suffix])) {
    suffix -= 1
  }
  const midBase = base.slice(prefix, base.length - suffix)
  const midTarget = target.slice(prefix, target.length - suffix)
  if (midBase.length === 0 || midTarget.length === 0) {
    return [{ start: prefix, end: base.length - suffix, replacement: midTarget }]
  }
  const shorterLength = Math.min(
    wordsWithSpaceDiff.tokenize(midBase).length,
    wordsWithSpaceDiff.tokenize(midTarget).length
  )
  const changes = diffWithinBudget(budget, shorterLength, (maxEditLength) =>
    diffWordsWithSpace(midBase, midTarget, { maxEditLength })
  )
  return changes ? changesToStringEdits(changes, prefix) : null
}

/** The same edits, with each insertion behind the text it could also stand in front of. */
function placeInsertionsLast(base: string, edits: BaseEdit<string>[]): BaseEdit<string>[] {
  return edits.map((edit, index) => {
    const { start, end, replacement } = edit
    if (start !== end || !replacement) {
      return edit
    }
    const limit = (edits[index + 1]?.start ?? base.length) - start
    let shift = 0
    while (shift < limit && base[start + shift] === replacement[shift % replacement.length]) {
      shift += 1
    }
    const turn = shift % replacement.length
    return {
      start: start + shift,
      end: start + shift,
      replacement: replacement.slice(turn) + replacement.slice(0, turn)
    }
  })
}

/** Whether theirs inserts text at the end of a line or table row where ours inserts text, too. */
function insertionsMeetAtLineEnd(
  base: string,
  oursFirst: BaseEdit<string>[],
  oursLast: BaseEdit<string>[],
  theirs: BaseEdit<string>[]
): boolean {
  let index = 0
  return theirs.some(({ start, end }) => {
    while (index < oursLast.length && oursLast[index].start < start) {
      index += 1
    }
    const ours = oursFirst.at(index)
    return (
      start > 0 &&
      start === end &&
      ours !== undefined &&
      ours.start === ours.end &&
      ours.start <= start &&
      /^[ \t|]*(?:\n|$)/.test(base.slice(start))
    )
  })
}

function mergeChars3Way(
  base: string,
  ours: string,
  theirs: string,
  budget: DiffBudget
): string | null {
  if (ours === base) {
    return theirs
  }
  if (theirs === base || ours === theirs) {
    return ours
  }
  const oursEdits = trimmedCharEdits(base, ours, budget)
  const theirsEdits = trimmedCharEdits(base, theirs, budget)
  if (!oursEdits || !theirsEdits) {
    return null
  }
  return mergeStringEdits(base, oursEdits, theirsEdits, (_b, _o, t) => t)
}

function mergeWords3WayDirect(
  base: string,
  ours: string,
  theirs: string,
  budget: DiffBudget,
  theirsFirst: boolean,
  onMeetAtLineEnd?: () => void
): string | null {
  if (ours === base) {
    return theirs
  }
  if (theirs === base || ours === theirs) {
    return ours
  }
  const oursEdits = trimmedWordEdits(base, ours, budget)
  const theirsEdits = trimmedWordEdits(base, theirs, budget)
  if (!oursEdits || !theirsEdits) {
    return null
  }
  const oursLast = placeInsertionsLast(base, oursEdits)
  if (theirsFirst) {
    return mergeStringEdits(base, oursLast, theirsEdits, (b, o, t) =>
      b === '' ? t + o : mergeChars3Way(b, o, t, budget)
    )
  }
  if (insertionsMeetAtLineEnd(base, oursEdits, oursLast, theirsEdits)) {
    onMeetAtLineEnd?.()
  }
  return mergeStringEdits(base, oursEdits, theirsEdits, (b, o, t) =>
    mergeChars3Way(b, o, t, budget)
  )
}

/** `theirsFirst` puts text that ours inserts behind text that theirs inserts at the same place. */
export function mergeWords3Way(
  base: string,
  ours: string,
  theirs: string,
  budget: DiffBudget,
  theirsFirst = false,
  onMeetAtLineEnd?: () => void
): string | null {
  if (ours === base) {
    return theirs
  }
  if (theirs === base || ours === theirs) {
    return ours
  }
  if (Math.max(base.length, ours.length) > LARGE_HUNK_WINDOW_THRESHOLD) {
    const theirsEdits = trimmedWordEdits(base, theirs, budget)
    if (!theirsEdits) {
      return null
    }
    const anchored = mergeLargeHunkWithAnchors(
      base,
      ours,
      theirsEdits,
      applyStringEdits,
      (b, o, t) => mergeWords3WayDirect(b, o, t, budget, theirsFirst, onMeetAtLineEnd)
    )
    if (anchored !== null) {
      return anchored
    }
  }
  return mergeWords3WayDirect(base, ours, theirs, budget, theirsFirst, onMeetAtLineEnd)
}
