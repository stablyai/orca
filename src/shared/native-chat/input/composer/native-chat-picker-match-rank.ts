import type { NativeChatPickerItem } from './native-chat-picker-items'
import {
  includesComposedSearchText,
  matchComposedSearchText,
  type ComposedSearchQuery
} from '../../../quick-open/quick-open-path-search'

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
  let rank = matchComposedSearchText(item.name.toLowerCase(), query, getNameRank)
  if (item.displayName) {
    rank = bestRankWithLabel(
      rank,
      matchComposedSearchText(item.displayName.toLowerCase(), query, getNameRank)
    )
  }
  for (const alias of item.aliases ?? NO_ALIASES) {
    rank = bestRankWithLabel(
      rank,
      matchComposedSearchText(alias.toLowerCase(), query, getNameRank)
    )
  }
  if (rank !== null) {
    return rank
  }
  if (
    matchDescriptions &&
    item.description &&
    includesComposedSearchText(item.description.toLowerCase(), query)
  ) {
    return 4
  }
  return null
}

/** A provider's own name match outranks an alias or display name match of the same tier. */
function bestRankWithLabel(rank: number | null, labelRank: number | null): number | null {
  return labelRank !== null && (rank === null || labelRank + 0.5 < rank) ? labelRank + 0.5 : rank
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
