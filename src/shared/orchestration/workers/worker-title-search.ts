import { lowerQuickOpenText } from '../../quick-open/quick-open-path-search'

/** Longest search a host accepts; a title is short, so more never helps. */
export const WORKER_TITLE_QUERY_MAX = 200

/** A test for titles that hold every word of the query, in any order and case; null for a blank query. */
export function workerTitleMatcher(query: string): ((title: string) => boolean) | null {
  const words = lowerQuickOpenText(query).split(/\s+/).filter(Boolean)
  if (words.length === 0) {
    return null
  }
  return (title) => {
    const text = lowerQuickOpenText(title)
    return words.every((word) => text.includes(word))
  }
}
