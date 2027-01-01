import { diffArrays, type ChangeObject } from 'diff'
import { createMarkdownFenceTracker } from '../markdown-fence-scanner'
import { detectDominantEol, restoreEol, toLf } from '../../editor/saving/editor-line-endings'
import { diffWithinBudget, type DiffBudget } from './rich-markdown-diff-budget'
import { mergeEdits, type BaseEdit } from './rich-markdown-edit-merge'
import { matchListIndents, nestsListsLikeEdit } from './rich-markdown-list-indent-style'
import {
  matchInsertedListMarkers,
  onlyDropsTrailingListItemSpaces
} from './rich-markdown-list-marker-style'
import { createTablePaddingMatcher, isPipeTable } from './rich-markdown-table-source-style'
import { mergeWords3Way } from './rich-markdown-three-way-merge'

// Bound UTF-16 length so the throwaway safety parse stays within the serialization debounce budget.
const RECONCILE_SIZE_CAP_CODE_UNITS = 50_000

// Bound replacement-heavy diffs; canonical fallback handles edits that exceed this budget.
const RECONCILE_DIFF_BUDGET: DiffBudget = { steps: 250_000, isShared: false }

type ReconcileSerializedMarkdownParams = {
  /** Source-style baseline, possibly noncanonical or CRLF. */
  originalSource: string
  /** Canonical serialization of `originalSource` (what getMarkdown returns unedited). */
  baseCanonical: string
  /** Canonical serialization after the user's edit (getMarkdown, always LF). */
  edited: string
  /** Reparse through the live pipeline; a null result is a failed proof requiring canonical fallback. Null when the caller proves the result. */
  roundTrip: ((markdown: string) => string | null) | null
  /** Limits the diffs; over it, the edit is kept as it is. */
  budget?: DiffBudget
  /** Longer noncanonical text (UTF-16 length) keeps the canonical edit. */
  maxLength?: number
}

export function restoreMarkdownSourceEol(markdown: string, source: string): string {
  return restoreEol(toLf(markdown), detectDominantEol(source))
}

/** Preserve untouched source style only when the edited document survives the render-equivalence proof; otherwise use canonical output. */
export function reconcileSerializedMarkdown({
  originalSource,
  baseCanonical,
  edited,
  roundTrip,
  budget = RECONCILE_DIFF_BUDGET,
  maxLength = RECONCILE_SIZE_CAP_CODE_UNITS
}: ReconcileSerializedMarkdownParams): string {
  if (edited === baseCanonical) {
    return originalSource
  }

  // Merge in LF space, then restore source EOL on every non-verbatim return.
  const eol = detectDominantEol(originalSource)
  const originalSourceLf = toLf(originalSource)
  const baseLf = toLf(baseCanonical)
  const editedLf = toLf(edited)

  // Canonical source needs no reparse; restrict trailing newlines to avoid adding &nbsp; paragraphs or dropping real empty blocks.
  const originalTrailingNewlines = originalSourceLf.match(/\n+$/)?.[0] ?? ''
  const matchTightLists = createTightListMatcher(originalSourceLf)
  const tightBase = matchTightLists(baseLf)
  const isTightened = tightBase !== baseLf
  if (
    originalTrailingNewlines.length <= 1 &&
    !editedLf.endsWith('\n') &&
    stripTrailingNewlines(originalSourceLf) ===
      stripTrailingNewlines(isTightened ? matchTightLists(baseLf, true) : baseLf)
  ) {
    // No reparse proves this path, so only blank lines between unedited lines may go.
    const unprovedEdit = isTightened ? matchTightLists(editedLf, true) : editedLf
    return restoreEol(unprovedEdit + originalTrailingNewlines, eol)
  }

  if (Math.max(originalSource.length, baseCanonical.length, edited.length) > maxLength) {
    return restoreEol(editedLf, eol)
  }

  // Strip a single trailing EOF newline during merge so EOF edits land before it.
  const preserveSingleTrailingNewline =
    originalTrailingNewlines.length === 1 && !baseLf.endsWith('\n') && !editedLf.endsWith('\n')
  const mergeOurs = preserveSingleTrailingNewline ? originalSourceLf.slice(0, -1) : originalSourceLf

  const matchTablePadding = createTablePaddingMatcher(mergeOurs)
  // Escapes can make every row differ from its source, which leaves a diff nothing to align by.
  let alignsByPosition = isPipeTable(mergeOurs)
  const merge = (
    base: string,
    edit: string,
    editFirst = false,
    onMeetAtLineEnd?: () => void
  ): string | null =>
    mergeLines3Way(
      matchTablePadding(base),
      mergeOurs,
      matchTablePadding(edit),
      budget,
      editFirst,
      alignsByPosition,
      onMeetAtLineEnd
    )
  const tightEdit = isTightened ? matchTightLists(editedLf) : editedLf
  let reopenedEdit: string | null | undefined
  const tried = new Set<string>()
  const provedSource = (sourceLf: string): string | null => {
    if (tried.has(sourceLf)) {
      return null
    }
    tried.add(sourceLf)
    const reconciledLf = preserveSingleTrailingNewline ? `${sourceLf}\n` : sourceLf
    if (!roundTrip) {
      return reconciledLf
    }
    // Reject placements that open unlike the canonical edit, which may itself reopen changed.
    const reparsed = roundTrip(reconciledLf)
    if (reparsed === null) {
      return null
    }
    const reparsedLf = toLf(reparsed)
    // Prefer matching the live list boundaries before comparing with the potentially joined canonical reparse.
    if (reparsedLf !== editedLf && !onlyDropsTrailingListItemSpaces(editedLf, reparsedLf)) {
      reopenedEdit ??= roundTrip(editedLf)
      if (reparsed !== reopenedEdit) {
        return null
      }
    }
    return reconciledLf
  }
  // An edited item's own marker can still fail the proof where its list's passes.
  const provedMerge = (merged: string | null): string | null =>
    merged === null
      ? null
      : (provedSource(matchInsertedListMarkers(merged, mergeOurs)) ??
        provedSource(matchInsertedListMarkers(merged, mergeOurs, false)) ??
        provedSource(merged))
  // Matched indents are a guess, so they need a proof of their own.
  const provedIndentedMerge = (matchPadding: boolean): string | null => {
    const indented = roundTrip && matchListIndents(mergeOurs, [tightBase, tightEdit], matchPadding)
    const merged = indented && merge(indented[0], indented[1])
    return merged && nestsListsLikeEdit(merged, tightEdit) ? provedMerge(merged) : null
  }
  // Typed right where the source goes on unseen: a blank line, spaces, a cell too many.
  const provedEditFirstMerge = (): string | null => provedMerge(merge(tightBase, tightEdit, true))
  const provedAlignment = (): string | null => {
    let meetAtLineEnd = false
    const mergedLf = merge(tightBase, tightEdit, false, () => {
      meetAtLineEnd = true
    })
    if (mergedLf === null) {
      return null
    }
    // Each failed proof reopens the file, so the likelier order goes first.
    const triesEditFirst = roundTrip !== null && meetAtLineEnd
    return (
      provedIndentedMerge(false) ??
      (triesEditFirst ? provedEditFirstMerge() : null) ??
      provedMerge(mergedLf) ??
      (triesEditFirst ? null : provedEditFirstMerge()) ??
      // Without the blank line, some edits would turn the list below into text.
      (isTightened ? provedMerge(merge(baseLf, editedLf)) : null) ??
      // Last: an item that moves keeps its own padding, which can differ from its new level's.
      provedIndentedMerge(true)
    )
  }
  let provedLf = provedAlignment()
  if (provedLf === null && alignsByPosition) {
    alignsByPosition = false
    provedLf = provedAlignment()
  }
  return restoreEol(provedLf ?? editedLf, eol)
}

/** The writer adds a blank line before some nested numbered lists; leave it out, except in code, where the source has none. */
function createTightListMatcher(
  source: string
): (markdown: string, betweenSourceLinesOnly?: boolean) => string {
  const tightNumbers = new Set<string>()
  const tightLines = new Set<string>()
  for (const match of source.matchAll(/(?<=\S[ \t]*\n)[ \t]+(\d+)[.)][ \t]/g)) {
    tightNumbers.add(match[1])
    const lines = linesAround(source, match.index, match.index)
    // Changing the kind of list around a quote can turn the steps below it into text, so that needs the reparse.
    if (!lines.startsWith('>')) {
      tightLines.add(lines)
    }
  }
  if (tightNumbers.size === 0) {
    return (markdown) => markdown
  }
  return (markdown, betweenSourceLinesOnly = false) => {
    const fences = createMarkdownFenceTracker()
    let fenceIndent = ''
    return markdown.replace(
      /^([ \t]*)(?:\n(?=[ \t]+(\d+)\. )|(?=```|~~~).*)/gm,
      (text, indent: string, number: string | undefined, offset: number) => {
        if (number === undefined) {
          // The serializer closes a fence at its opening's indentation.
          if (!fences.insideFence || indent === fenceIndent) {
            fences.consumeRange(text, indent.length, text.length)
            fenceIndent = indent
          }
          return text
        }
        return !fences.insideFence &&
          tightNumbers.has(number) &&
          (!betweenSourceLinesOnly ||
            tightLines.has(linesAround(markdown, offset, offset + text.length)))
          ? ''
          : text
      }
    )
  }
}

/** The line that ends at `end` and the line that starts at `start`, alike when a step is only renumbered or indented. */
function linesAround(text: string, end: number, start: number): string {
  const lineEnd = text.indexOf('\n', start)
  const lines =
    text.slice(end < 2 ? 0 : text.lastIndexOf('\n', end - 2) + 1, end) +
    text.slice(start, lineEnd === -1 ? undefined : lineEnd)
  return lines.replace(
    /^( *)(\d+(\. ))?(.*\n)\1( *)/,
    (_, _indent, number = '', mark = '', step: string, gap: string) =>
      `${mark}${step}${gap.length - number.length} `
  )
}

function stripTrailingNewlines(lfText: string): string {
  return lfText.replace(/\n+$/, '')
}

function splitLinesKeepNewline(text: string): string[] {
  if (text.length === 0) {
    return []
  }
  const lines: string[] = []
  let start = 0
  while (start < text.length) {
    const nl = text.indexOf('\n', start)
    if (nl === -1) {
      lines.push(text.slice(start))
      break
    }
    lines.push(text.slice(start, nl + 1))
    start = nl + 1
  }
  return lines
}

function normalizeLineForAlignment(line: string): string {
  const trimmed = line.trim()
  if (trimmed.length === 0) {
    return ''
  }
  const stripped = trimmed
    .replace(/^(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+|>\s*)+/, '')
    .replace(/\s+#+\s*$/, '')
    .replace(/\[([^\]]+)\](?:\([^)]*\)|\[[^\]]*\])/g, '$1')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^\| ?| ?\|$/g, '')
    .trim()
  return stripped.length > 0 ? stripped : trimmed
}

function trimmedLineEdits(
  baseLines: string[],
  theirsLines: string[],
  budget: DiffBudget
): BaseEdit<string[]>[] | null {
  const minLen = Math.min(baseLines.length, theirsLines.length)
  let prefix = 0
  while (prefix < minLen && baseLines[prefix] === theirsLines[prefix]) {
    prefix += 1
  }
  let suffix = 0
  const maxSuffix = minLen - prefix
  while (
    suffix < maxSuffix &&
    baseLines[baseLines.length - 1 - suffix] === theirsLines[theirsLines.length - 1 - suffix]
  ) {
    suffix += 1
  }
  const midBase = baseLines.slice(prefix, baseLines.length - suffix)
  const midTheirs = theirsLines.slice(prefix, theirsLines.length - suffix)
  if (midBase.length === 0 && midTheirs.length === 0) {
    return []
  }
  if (midBase.length === 0 || midTheirs.length === 0) {
    return [{ start: prefix, end: baseLines.length - suffix, replacement: midTheirs }]
  }
  const changes = diffWithinBudget(
    budget,
    Math.min(midBase.length, midTheirs.length),
    (maxEditLength) => diffArrays(midBase, midTheirs, { maxEditLength })
  )
  return changes ? arrayChangesToLineEdits(midBase, midTheirs, changes, prefix) : null
}

function arrayChangesToLineEdits(
  baseLines: string[],
  targetLines: string[],
  changes: ChangeObject<string[]>[],
  baseOffset = 0
): BaseEdit<string[]>[] {
  const edits: BaseEdit<string[]>[] = []
  let baseIdx = 0
  let targetIdx = 0
  let i = 0
  while (i < changes.length) {
    const change = changes[i]
    if (!change.added && !change.removed) {
      for (let k = 0; k < change.count; k += 1) {
        if (baseLines[baseIdx + k] !== targetLines[targetIdx + k]) {
          edits.push({
            start: baseOffset + baseIdx + k,
            end: baseOffset + baseIdx + k + 1,
            replacement: [targetLines[targetIdx + k]]
          })
        }
      }
      baseIdx += change.count
      targetIdx += change.count
      i += 1
      continue
    }
    const start = baseOffset + baseIdx
    let removedCount = 0
    const addedLines: string[] = []
    while (i < changes.length && (changes[i].added || changes[i].removed)) {
      if (changes[i].removed) {
        removedCount += changes[i].count
      } else if (changes[i].added) {
        for (let k = 0; k < changes[i].count; k += 1) {
          addedLines.push(targetLines[targetIdx + k])
        }
        targetIdx += changes[i].count
      }
      i += 1
    }
    edits.push({ start, end: start + removedCount, replacement: addedLines })
    baseIdx += removedCount
  }
  return edits
}

function applyLineEdits(
  baseLines: string[],
  edits: BaseEdit<string[]>[],
  baseOffset: number
): string {
  const out: string[] = []
  let pos = 0
  for (const edit of edits) {
    const relStart = edit.start - baseOffset
    const relEnd = edit.end - baseOffset
    for (let k = pos; k < relStart; k += 1) {
      out.push(baseLines[k])
    }
    for (const line of edit.replacement) {
      out.push(line)
    }
    pos = relEnd
  }
  for (let k = pos; k < baseLines.length; k += 1) {
    out.push(baseLines[k])
  }
  return out.join('')
}

function alignLines(
  baseLines: string[],
  oursLines: string[],
  budget: DiffBudget
): ChangeObject<string[]>[] | undefined {
  const baseNorm = baseLines.map(normalizeLineForAlignment)
  const oursNorm = oursLines.map(normalizeLineForAlignment)
  return diffWithinBudget(budget, Math.min(baseNorm.length, oursNorm.length), (maxEditLength) =>
    diffArrays(baseNorm, oursNorm, { maxEditLength })
  )
}

function mergeLines3Way(
  base: string,
  ours: string,
  theirs: string,
  budget: DiffBudget,
  theirsFirst: boolean,
  alignsByPosition: boolean,
  onMeetAtLineEnd?: () => void
): string | null {
  const baseLines = splitLinesKeepNewline(base)
  const oursLines = splitLinesKeepNewline(ours)
  const theirsLines = splitLinesKeepNewline(theirs)

  const theirsEdits = trimmedLineEdits(baseLines, theirsLines, budget)
  if (!theirsEdits) {
    return null
  }
  if (theirsEdits.length === 0) {
    return ours
  }

  const oursChanges =
    alignsByPosition && baseLines.length === oursLines.length
      ? [{ value: baseLines, count: baseLines.length, added: false, removed: false }]
      : alignLines(baseLines, oursLines, budget)
  if (!oursChanges) {
    return null
  }
  const oursEdits = arrayChangesToLineEdits(baseLines, oursLines, oursChanges)

  return mergeEdits<string[], string[]>(oursEdits, theirsEdits, {
    baseLength: baseLines.length,
    isEqual: (a, b) => a.length === b.length && a.every((line, index) => line === b[index]),
    emitBaseRange: (out, from, to) => {
      for (let k = from; k < to; k += 1) {
        out.push(baseLines[k])
      }
    },
    emitReplacement: (out, lines) => {
      out.push(...lines)
    },
    sliceBase: (from, to) => baseLines.slice(from, to),
    applyCluster: applyLineEdits,
    toText: (lines) => lines.join(''),
    seqToText: (lines) => lines.join(''),
    // A deleted line takes its source-only indent along instead of leaving it on the next line.
    resolveConflict: (b, o, t) =>
      t === '' && normalizeLineForAlignment(b) === normalizeLineForAlignment(o)
        ? ''
        : mergeWords3Way(b, o, t, budget, theirsFirst, onMeetAtLineEnd)
  })
}
