/** Separates text the transcript draws as separate nodes, so a match never spans two. */
export const NATIVE_CHAT_FIND_SEGMENT_BREAK = '\u0000'

/** Non-overlapping matches in case-folded text, as the transcript's Find counts them; never across
 *  two runs, and with no allocation per match. */
export function countNativeChatFindMatches(foldedText: string, foldedQuery: string): number {
  if (!foldedQuery || foldedQuery.includes(NATIVE_CHAT_FIND_SEGMENT_BREAK)) {
    return 0
  }
  let count = 0
  for (let at = foldedText.indexOf(foldedQuery); at !== -1; count++) {
    at = foldedText.indexOf(foldedQuery, at + foldedQuery.length)
  }
  return count
}
