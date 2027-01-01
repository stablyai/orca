import { detectDominantEol, restoreEol, toLf } from '../../editor/saving/editor-line-endings'
import type { DiffBudget } from './rich-markdown-diff-budget'
import { mergeLines3Way } from './rich-markdown-line-merge'
import { matchListIndents, nestsListsLikeEdit } from './rich-markdown-list-indent-style'
import {
  matchInsertedListMarkers,
  onlyDropsTrailingListItemSpaces
} from './rich-markdown-list-marker-style'
import { createTablePaddingMatcher, isPipeTable } from './rich-markdown-table-source-style'
import { createTightListMatcher } from './rich-markdown-tight-lists'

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

function stripTrailingNewlines(lfText: string): string {
  return lfText.replace(/\n+$/, '')
}
