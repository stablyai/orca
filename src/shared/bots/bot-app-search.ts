import { foldLatinAccents } from '../text/latin-accent-folding'

// Why: lowercase first, so Turkish İ and I both fold to i in every locale.
const searchable = (text: string): string => foldLatinAccents(text.toLocaleLowerCase())

/** Whether an app list's search shows a row with these texts; Latin accents don't count. */
export function matchesAppQuery(query: string, ...texts: string[]): boolean {
  const needle = searchable(query.trim())
  return !needle || texts.some((text) => searchable(text).includes(needle))
}
