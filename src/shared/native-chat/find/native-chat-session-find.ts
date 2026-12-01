/** A place in a chat's matches: the occurrence-th match inside one message. */
export type NativeChatFindPosition = {
  entryId: string
  occurrence: number
  /** Journal sequence of the message, so jumping can materialize a bounded window around it. */
  sequence?: number
}

export type NativeChatFindInput = {
  query: string
  /** Where stepping starts, such as the match on screen. */
  start?: NativeChatFindPosition
  /** Steps from `start` (or the first match), wrapping. */
  offset?: number
  /** An absolute match index; wins over start and offset. */
  index?: number
}

export type NativeChatFindNavigationEntry = {
  entryId: string
  count: number
  /** Index of this message's first match among all matches. */
  startIndex: number
  sequence?: number
}

export type NativeChatFindResult = {
  totalMatches: number
  activeIndex: number
  /** Messages with matches around the selected one, so nearby steps need no host call. */
  navigation: NativeChatFindNavigationEntry[]
  match: NativeChatFindPosition | null
}

/** `unsupported`: this chat's history is not searchable on its host; the bar searches what is drawn. */
export type NativeChatFindOutcome = NativeChatFindResult | { unsupported: true } | { error: string }

/** One searchable message and how many times it holds the query, in chat order. */
export type NativeChatFindDocument = { entryId: string; count: number }

/** The match `delta` steps from `activeIndex`, when the result's navigation holds it. */
export function stepNativeChatFindLocally(
  result: NativeChatFindResult,
  activeIndex: number,
  delta: number
): { activeIndex: number; match: NativeChatFindPosition } | null {
  const total = result.totalMatches
  if (total <= 0) {
    return null
  }
  const next = (((activeIndex + delta) % total) + total) % total
  const entry = result.navigation.find(
    (candidate) => next >= candidate.startIndex && next < candidate.startIndex + candidate.count
  )
  return entry
    ? {
        activeIndex: next,
        match: {
          entryId: entry.entryId,
          occurrence: next - entry.startIndex,
          ...(entry.sequence !== undefined ? { sequence: entry.sequence } : {})
        }
      }
    : null
}
