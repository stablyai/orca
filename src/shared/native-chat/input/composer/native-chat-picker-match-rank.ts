import type { NativeChatPickerItem } from './native-chat-picker-items'
import {
  matchComposedSearchText,
  type ComposedSearchQuery
} from '../../../quick-open/quick-open-path-search'

// Picker match tiers: an exact name beats a prefix, and a provider's display name or alias ranks like the name it stands for.
const NO_ALIASES: readonly string[] = []

type RankedText = Pick<NativeChatPickerItem, 'name' | 'description'> & {
  aliases?: readonly string[]
  displayName?: string
}

export function getMatchRank(
  item: RankedText,
  query: ComposedSearchQuery,
  matchDescriptions: boolean
): number | null {
  // Why: macOS can store a skill or command name decomposed (NFD) while typed text is composed (NFC).
  let rank = bestRank(null, matchComposedSearchText(item.name.toLowerCase(), query, getNameRank))
  if (item.displayName) {
    rank = bestRank(
      rank,
      matchComposedSearchText(item.displayName.toLowerCase(), query, getNameRank)
    )
  }
  for (const alias of item.aliases ?? NO_ALIASES) {
    // A provider's own name match outranks an alias match of the same tier.
    const aliasRank = getNameRank(alias, query.lower)
    if (aliasRank !== null && (rank === null || aliasRank + 0.5 < rank)) {
      rank = aliasRank + 0.5
    }
  }
  if (rank !== null) {
    return rank
  }
  if (matchDescriptions && item.description?.toLowerCase().includes(query.lower)) {
    return 4
  }
  return null
}

/** The better (lower) of two match tiers; null when neither matched. */
function bestRank(best: number | null, candidate: number | null): number | null {
  return candidate !== null && (best === null || candidate < best) ? candidate : best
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
