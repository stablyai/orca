// Client-side search over a bot's loaded Items groups: matches title and #number only,
// case- and accent-insensitive, keeping matched rows in their groups and dropping empty ones.
import { formatBotItemNumber } from './bot-items'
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

export type BotItemSearchMatch = { titleRanges: BotSearchRange[]; numberRanges: BotSearchRange[] }
export type BotItemsSearchResult = {
  groups: BotItemGroups
  matches: ReadonlyMap<string, BotItemSearchMatch>
  total: number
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
  return (query) => {
    const parsed = parseBotSearchQuery(query)
    if (!parsed) {
      return null
    }
    const matches = new Map<string, BotItemSearchMatch>()
    const nextGroups: BotItemGroups = {
      needs_you: [],
      working: [],
      waiting: [],
      planned: [],
      snoozed: [],
      stale: [],
      closed: []
    }
    let total = 0
    for (const { id, entries } of indexed) {
      for (const { item, title, number } of entries) {
        const titleRanges = matchIndexed(title, parsed)
        const numberRanges = matchIndexed(number, parsed)
        if (!titleRanges && !numberRanges) {
          continue
        }
        nextGroups[id].push(item)
        matches.set(item.uid, { titleRanges: titleRanges ?? [], numberRanges: numberRanges ?? [] })
        total += 1
      }
    }
    return { groups: nextGroups, matches, total }
  }
}

export function botItemTitleSnippet(title: string, ranges: readonly BotSearchRange[]) {
  return botPurposeSnippet(title, ranges, BOT_ITEM_TITLE_SNIPPET_LEAD)
}
