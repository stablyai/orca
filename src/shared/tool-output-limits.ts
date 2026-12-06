// How much one tool answer may hand an agent: lists are pages, long text is paged by offset, and
// content still too long is cut with a marker that says so, never silently. Orca's own paging lines
// go after the capped content, so they always survive.

import {
  isHighSurrogate,
  isLowSurrogate,
  sliceAtCodeUnitLimit
} from './text/surrogate-safe-text-slice'

export const TOOL_LIST_PAGE_SIZE = 20
export const TOOL_OUTPUT_MAX_CHARS = 20_000
/** A text page leaves room under the cap for Orca's lines and fences around it. */
export const TOOL_TEXT_PAGE_CHARS = 16_000
/** The most bytes one answer carries (a download, an attachment): base64 of this fits a paired
 *  server's 4 MiB reply with room to spare. */
export const TOOL_DOWNLOAD_MAX_BYTES = 2_900_000

/** Clamps `offset` into `[0, text.length]` and advances past a low surrogate inside a valid pair. */
export function alignTextOffset(text: string, offset = 0): number {
  const start = Math.min(Math.max(0, Number.isFinite(offset) ? Math.floor(offset) : 0), text.length)
  return start > 0 &&
    start < text.length &&
    isLowSurrogate(text.charCodeAt(start)) &&
    isHighSurrogate(text.charCodeAt(start - 1))
    ? start + 1
    : start
}

/** One page of a long text, and where the next one starts when there is more. */
export function pageOfText(
  text: string,
  offset = 0,
  size = TOOL_TEXT_PAGE_CHARS
): { text: string; total: number; nextOffset?: number } {
  const start = alignTextOffset(text, offset)
  const pageSize = Number.isFinite(size) ? Math.floor(size) : TOOL_TEXT_PAGE_CHARS
  if (pageSize <= 0 || start >= text.length) {
    return { text: '', total: text.length }
  }
  let page = sliceAtCodeUnitLimit(text.slice(start), pageSize)
  // Guarantee forward progress when `pageSize >= 1` so pagination never loops on a surrogate pair.
  if (page.length === 0) {
    const step =
      start + 1 < text.length &&
      isHighSurrogate(text.charCodeAt(start)) &&
      isLowSurrogate(text.charCodeAt(start + 1))
        ? 2
        : 1
    page = text.slice(start, start + step)
  }
  const end = start + page.length
  return {
    text: page,
    total: text.length,
    ...(end < text.length ? { nextOffset: end } : {})
  }
}

/** Orca's line saying content was cut, and how to see less at once. */
export function truncationNote(length: number, hint: string, kept: number): string {
  return `[Orca: truncated at ${kept} of ${length} characters. ${hint}]`
}

/** Content cut at the limit with a marker naming how to see less at once; add paging lines after. */
export function capToolOutput(text: string, hint: string, max = TOOL_OUTPUT_MAX_CHARS): string {
  if (text.length <= max) {
    return text
  }
  const clipped = sliceAtCodeUnitLimit(text, max)
  return `${clipped}\n${truncationNote(text.length, hint, clipped.length)}`
}

export function formatMegabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1).replace(/\.0$/, '')} MB`
}
