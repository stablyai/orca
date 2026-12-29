/** Separates text the transcript draws as separate nodes, so a match never spans two. */
export const NATIVE_CHAT_FIND_SEGMENT_BREAK = '\u0000'

/** The last match end carries non-overlap across scan slices. */
export function scanNativeChatFindMatches(
  foldedText: string,
  foldedQuery: string
): { count: number; end: number } {
  let count = 0
  let end = 0
  if (!foldedQuery) {
    return { count, end }
  }
  for (
    let at = foldedText.indexOf(foldedQuery);
    at !== -1;
    at = foldedText.indexOf(foldedQuery, end)
  ) {
    count++
    end = at + foldedQuery.length
  }
  return { count, end }
}
