import { findTextMatchRanges } from '../../text-search/text-match-ranges'

/** Separates text the transcript draws as separate nodes, so a match never spans two. */
export const NATIVE_CHAT_FIND_SEGMENT_BREAK = '\u0000'

/** Matches as the transcript's Find counts them: case-insensitive, never across two runs. */
export function countNativeChatFindMatches(text: string, query: string): number {
  return query.includes(NATIVE_CHAT_FIND_SEGMENT_BREAK)
    ? 0
    : findTextMatchRanges(text, query).length
}
