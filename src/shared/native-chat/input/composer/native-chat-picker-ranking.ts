import type { NativeChatPickerItem } from './native-chat-picker-items'
import { compareRankedPickerEntries } from './native-chat-picker-skill-selection'

type NamedPickerItem = Exclude<NativeChatPickerItem, { kind: 'prompt' }>

export function rankItems<T extends NamedPickerItem>(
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
    .sort(compareRankedPickerEntries)
    .map((entry) => entry.item)
}

// Commands, prompts and skills render in that order, and Enter uses this index into it.
// An exact name in the later section has to beat a fuzzy name in the earlier one.
export function preferredNativeChatPickerIndex(
  items: readonly NativeChatPickerItem[],
  query: string
): number {
  let bestIndex = 0
  let bestRank = Number.POSITIVE_INFINITY
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    const rank =
      item.kind === 'prompt'
        ? nativeChatPromptRank(item.matchKey, query)
        : item.kind === 'skill' && item.unavailableReason
          ? null
          : getMatchRank(item, query, true)
    if (rank !== null && rank < bestRank) {
      bestRank = rank
      bestIndex = index
    }
  }
  return bestIndex
}

const NO_ALIASES: readonly string[] = []

function getMatchRank(
  item: Pick<NamedPickerItem, 'name' | 'description'> & { aliases?: readonly string[] },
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

/** A prompt's label matches on the tiers a name does (exact, prefix, substring), lowercase and
 *  without diacritics or spaces, so `/revisar` finds "Revisar mudanças". */
export function nativeChatPromptRank(matchKey: string, query: string): number | null {
  const typed = nativeChatPromptMatchKey(query)
  if (matchKey === typed) {
    return 0
  }
  if (matchKey.startsWith(typed)) {
    return 1
  }
  return matchKey.includes(typed) ? 2 : null
}

const COMBINING_MARKS = /\p{M}/gu
// NFD and lowercasing leave these whole: stroke letters have no decomposition, and ß uppercases to SS.
const FOLDED_LETTERS: Readonly<Record<string, string>> = { ł: 'l', ø: 'o', đ: 'd', ß: 'ss' }

export function nativeChatPromptMatchKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(COMBINING_MARKS, '')
    .toLowerCase()
    .replace(/[łøđß]/g, (letter) => FOLDED_LETTERS[letter] ?? letter)
    .replace(/\s+/g, '')
}
