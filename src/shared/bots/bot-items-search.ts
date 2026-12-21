// Client-side search over a bot's loaded Items groups: matches title and #number only,
// case- and accent-insensitive, keeping matched rows in their groups and dropping empty ones.
import { formatBotItemNumber, type BotItem } from './bot-items'
import { BOT_ITEM_GROUP_IDS, type BotItemGroups } from './bot-item-groups'
import {
  botPurposeSnippet,
  indexText,
  matchIndexed,
  parseBotSearchQuery,
  type BotSearchRange
} from './bot-sidebar-search'

/** Characters kept before a title match so a one-line row keeps the hit visible. */
export const BOT_ITEM_TITLE_SNIPPET_LEAD = 10

export type BotItemSearchMatch = {
  titleRanges: readonly BotSearchRange[]
  numberRanges: readonly BotSearchRange[]
}
export type BotItemsSearchResult = {
  groups: BotItemGroups
  matches: ReadonlyMap<string, BotItemSearchMatch>
}

const NO_RANGES: readonly BotSearchRange[] = Object.freeze([])

function sameRanges(a: readonly BotSearchRange[], b: readonly BotSearchRange[]): boolean {
  if (a === b) {
    return true
  }
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.start !== b[i]!.start || a[i]!.end !== b[i]!.end) {
      return false
    }
  }
  return true
}

export function sameBotItemSearchMatch(
  a: BotItemSearchMatch | undefined,
  b: BotItemSearchMatch | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  return sameRanges(a.titleRanges, b.titleRanges) && sameRanges(a.numberRanges, b.numberRanges)
}

/** Indexes each loaded item's title and `#number` once per list update for keystroke filtering. */
export function createBotItemsSearchIndex(
  groups: BotItemGroups
): (query: string) => BotItemsSearchResult | null {
  const indexed = BOT_ITEM_GROUP_IDS.map((id) => ({
    id,
    entries: groups[id].map((item) => ({
      item,
      title: indexText(item.title),
      number: indexText(formatBotItemNumber(item.number))
    }))
  }))
  let lastPhrase: string | null = null
  let lastResult: BotItemsSearchResult | null = null
  return (query) => {
    const parsed = parseBotSearchQuery(query)
    if (!parsed) {
      lastPhrase = null
      lastResult = null
      return null
    }
    if (parsed.phrase === lastPhrase && lastResult) {
      return lastResult
    }
    const previousMatches = lastResult?.matches
    const matches = new Map<string, BotItemSearchMatch>()
    const nextGroups: BotItemGroups = { ...groups }
    for (const { id, entries } of indexed) {
      const bucket: BotItem[] = []
      for (const { item, title, number } of entries) {
        const titleRanges = matchIndexed(title, parsed)
        const numberRanges = matchIndexed(number, parsed)
        if (!titleRanges && !numberRanges) {
          continue
        }
        bucket.push(item)
        const nextMatch: BotItemSearchMatch = {
          titleRanges: titleRanges ?? NO_RANGES,
          numberRanges: numberRanges ?? NO_RANGES
        }
        const prevMatch = previousMatches?.get(item.uid)
        matches.set(
          item.uid,
          prevMatch && sameBotItemSearchMatch(prevMatch, nextMatch) ? prevMatch : nextMatch
        )
      }
      nextGroups[id] = bucket
    }
    lastPhrase = parsed.phrase
    lastResult = { groups: nextGroups, matches }
    return lastResult
  }
}

export function botItemTitleSnippet(title: string, ranges: readonly BotSearchRange[]) {
  return botPurposeSnippet(title, ranges, BOT_ITEM_TITLE_SNIPPET_LEAD)
}
