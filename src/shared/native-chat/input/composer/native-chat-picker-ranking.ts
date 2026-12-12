import type { NativeChatPickerItem } from './native-chat-picker-items'
import { getMatchRank } from './native-chat-picker-match-rank'
import { compareRankedPickerEntries } from './native-chat-picker-skill-selection'
import { toComposedSearchQuery } from '../../../quick-open/quick-open-path-search'
import { stripUnsafeDisplayCharacters } from '../../../text/display-text-safety'

type NamedPickerItem = Exclude<NativeChatPickerItem, { kind: 'prompt' }>

export function rankItems<T extends NamedPickerItem>(
  entries: { item: T; stableOrder: number }[],
  query: string,
  matchDescriptions = true
): T[] {
  if (!query) {
    return entries.map((entry) => entry.item)
  }
  const searchQuery = toComposedSearchQuery(query)
  return entries
    .map((entry) => ({ ...entry, rank: getMatchRank(entry.item, searchQuery, matchDescriptions) }))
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
  const searchQuery = toComposedSearchQuery(query)
  let bestIndex = 0
  let bestRank = Number.POSITIVE_INFINITY
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    const rank =
      item.kind === 'prompt'
        ? nativeChatPromptRank(item.matchKey, query)
        : item.kind === 'skill' && item.unavailableReason
          ? null
          : getMatchRank(item, searchQuery, true)
    if (rank !== null && rank < bestRank) {
      bestRank = rank
      bestIndex = index
    }
  }
  return bestIndex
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
// NFD and lowercasing leave these whole: stroke letters have no decomposition, ß uppercases to SS,
// and a word-final Σ lowercases to ς.
const FOLDED_LETTERS: Readonly<Record<string, string>> = {
  ł: 'l',
  ø: 'o',
  đ: 'd',
  ß: 'ss',
  ς: 'σ'
}

/** Folds the label as its row shows it, so hidden characters the row strips never block a match. */
export function nativeChatPromptMatchKey(value: string): string {
  return stripUnsafeDisplayCharacters(value)
    .normalize('NFD')
    .replace(COMBINING_MARKS, '')
    .toLowerCase()
    .replace(/[łøđßς]/g, (letter) => FOLDED_LETTERS[letter] ?? letter)
    .replace(/\s+/g, '')
}
