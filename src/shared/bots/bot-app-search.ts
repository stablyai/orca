import { foldSearchText } from '../locale-lowercase-index'
import { foldLatinAccents } from '../text/latin-accent-folding'

const searchable = (text: string): string => foldLatinAccents(foldSearchText(text))

/** Whether an app list's search shows a row with these texts; Latin accents don't count. */
export function matchesAppQuery(query: string, ...texts: string[]): boolean {
  const needle = searchable(query.trim())
  return !needle || texts.some((text) => searchable(text).includes(needle))
}
