// A hit's snippet as the item search's host cuts it: the words the query matched wrapped in 【】 inside a
// little of what surrounds them. CJK prose writes 【】 too, so only the pair around the query is the mark.
import { escapeRegex } from '../text/regex-escaping'
import type { BotSearchRange } from './bot-sidebar-search'

/** The query as the host searched it: one line, runs of whitespace as one space. */
function searchedWords(query: string): string {
  return query.replace(/\s+/g, ' ').trim()
}

/** Where the query's words first sit in an item's title, case aside. */
export function botItemSearchTitleRanges(title: string, query: string): BotSearchRange[] {
  const words = searchedWords(query)
  const found = words ? new RegExp(escapeRegex(words), 'iu').exec(title) : null
  return found ? [{ start: found.index, end: found.index + found[0].length }] : []
}

/** The snippet without the host's mark, and where the matched words sit in it; no range when it has none. */
export function botItemSearchSnippetMark(
  snippet: string,
  query: string
): { text: string; ranges: BotSearchRange[] } {
  const words = searchedWords(query)
  const mark = words ? new RegExp(`【(${escapeRegex(words)})】`, 'iu').exec(snippet) : null
  const matched = mark?.[1]
  if (!mark || matched === undefined) {
    return { text: snippet, ranges: [] }
  }
  const start = mark.index
  return {
    text: `${snippet.slice(0, start)}${matched}${snippet.slice(start + mark[0].length)}`,
    ranges: [{ start, end: start + matched.length }]
  }
}
