import type { NativeChatPickerItem } from './native-chat-picker-items'

export function rankItems<T extends NativeChatPickerItem>(
  entries: { item: T; stableOrder: number }[],
  query: string,
  matchDescriptions = true
): T[] {
  if (!query) {
    return entries.map((entry) => entry.item)
  }
  return entries
    .map((entry) => ({ ...entry, rank: getMatchRank(entry.item, query, matchDescriptions) }))
    .filter((entry) => entry.rank !== null)
    .sort((a, b) => a.rank! - b.rank! || a.stableOrder - b.stableOrder)
    .map((entry) => entry.item)
}

// Commands render before skills, and Enter uses this index into that same order.
// An exact name in the later section has to beat a fuzzy name in the earlier one.
export function preferredNativeChatPickerIndex(
  items: readonly NativeChatPickerItem[],
  query: string
): number {
  let bestIndex = 0
  let bestRank = Number.POSITIVE_INFINITY
  for (let index = 0; index < items.length; index += 1) {
    const rank = getMatchRank(items[index], query, true)
    if (rank !== null && rank < bestRank) {
      bestRank = rank
      bestIndex = index
    }
  }
  return bestIndex
}

const NO_ALIASES: readonly string[] = []

function getMatchRank(
  item: Pick<NativeChatPickerItem, 'name' | 'description'> & { aliases?: readonly string[] },
  query: string,
  matchDescriptions: boolean
): number | null {
  const normalizedQuery = query.toLowerCase()
  let rank = getNameRank(item.name.toLowerCase(), normalizedQuery)
  for (const alias of item.aliases ?? NO_ALIASES) {
    // A provider's own name match outranks an alias match of the same tier.
    const aliasRank = getNameRank(alias, normalizedQuery)
    if (aliasRank !== null && (rank === null || aliasRank + 0.5 < rank)) {
      rank = aliasRank + 0.5
    }
  }
  if (rank !== null) {
    return rank
  }
  if (matchDescriptions && item.description?.toLowerCase().includes(normalizedQuery)) {
    return 4
  }
  return null
}

function getNameRank(name: string, query: string): number | null {
  if (name === query) {
    return 0
  }
  if (name.startsWith(query)) {
    return 1
  }
  if (name.includes(query)) {
    return 2
  }
  return isSubsequence(query, name) ? 3 : null
}

function isSubsequence(query: string, value: string): boolean {
  let queryIndex = 0
  for (const character of value) {
    if (character === query[queryIndex]) {
      queryIndex += 1
    }
    if (queryIndex === query.length) {
      return true
    }
  }
  return false
}
