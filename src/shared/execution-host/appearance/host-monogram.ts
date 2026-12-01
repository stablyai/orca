import { isConsonant, nameWords } from '../../appearance/monogram'

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u

/** One letter or digit, uppercased; null when the value has none. */
export function sanitizeHostMonogram(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const character = Array.from(value.trim()).find((candidate) => LETTER_OR_DIGIT.test(candidate))
  // Uppercasing can expand one code point to two (ß -> SS), so keep only the first.
  const [upper] = character ? Array.from(character.toUpperCase()) : []
  return upper ? upper : null
}

/**
 * The one character a host tile shows: the name's first letter, then later initials, then the rest
 * of the letters, skipping whatever other hosts already show.
 */
export function suggestHostMonogram(label: string, taken: Iterable<string> = []): string {
  const used = new Set(Array.from(taken, (text) => text.toUpperCase()))
  const words = nameWords(label)
  if (words.length === 0) {
    return '?'
  }
  const [first, ...rest] = words.map((word) => Array.from(word.toUpperCase()))
  const [lead, ...later] = first ?? []
  if (!lead) {
    return '?'
  }
  const candidates = [
    lead,
    ...rest.map((word) => word[0]),
    ...later.filter(isConsonant),
    ...later,
    ...rest.flatMap((word) => word.slice(1))
  ]
  const valid = candidates
    .map((candidate) => sanitizeHostMonogram(candidate))
    .filter((candidate): candidate is string => candidate !== null)
  return valid.find((candidate) => !used.has(candidate)) ?? valid[0] ?? '?'
}
