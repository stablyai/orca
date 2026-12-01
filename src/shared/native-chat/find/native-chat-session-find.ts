export type NativeChatFindPosition = { entryId: string; occurrence: number; sequence?: number }

export type NativeChatFindInput = {
  query: string
  start?: NativeChatFindPosition
  offset?: number
  index?: number
}

export type NativeChatFindNavigationEntry = {
  entryId: string
  count: number
  startIndex: number
  sequence?: number
}

export type NativeChatFindResult = {
  totalMatches: number
  activeIndex: number
  navigation: NativeChatFindNavigationEntry[]
  match: NativeChatFindPosition | null
}

export type NativeChatFindOutcome = NativeChatFindResult | { unsupported: true } | { error: string }
export type NativeChatFindDocument = { entryId: string; count: number }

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
  const entry = result.navigation.find((c) => next >= c.startIndex && next < c.startIndex + c.count)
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
