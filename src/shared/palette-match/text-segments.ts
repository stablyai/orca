import { codePointWidthAt } from '../text/surrogate-safe-text-slice'
import type { NormalizedText } from './normalized-text'
import { PALETTE_TYPO_MIN_LENGTH } from './typo-distance'

/** A maximal alphanumeric run inside an atom, e.g. `08` in `2026-08-13`. */
export type PaletteComponent = { start: number; end: number; text: string }

/** A component further split at letter/digit and camelCase boundaries. */
export type PaletteWord = {
  start: number
  end: number
  text: string
  codePointLength: number
  /** Letter-only and at least PALETTE_TYPO_MIN_LENGTH code points. */
  isTypoCandidate: boolean
}

/**
 * A whitespace-delimited chunk. Separator normalization is scoped to one atom so
 * a compact query can never join characters from two of them.
 */
export type PaletteAtom = {
  start: number
  end: number
  components: PaletteComponent[]
}

const ALPHANUMERIC = /[\p{L}\p{N}]/u
const LETTER = /\p{L}/u
const DIGIT = /\p{N}/u
const UPPERCASE = /\p{Lu}/u
const LOWERCASE = /\p{Ll}/u

function isAlphanumeric(char: string): boolean {
  return ALPHANUMERIC.test(char)
}

// Whole code points, as query parsing classifies them; a lone surrogate never matches \p{L}.
function characterAt(text: string, index: number): string {
  return codePointWidthAt(text, index) === 2 ? text.slice(index, index + 2) : (text[index] ?? '')
}

function originalIndexAt(text: NormalizedText, index: number): number {
  return text.starts ? text.starts[index] : index
}

function isCamelBoundary(
  text: NormalizedText,
  previousIndex: number,
  index: number,
  nextIndex: number,
  componentEnd: number
): boolean {
  const original = text.original
  const here = originalIndexAt(text, index)
  const before = originalIndexAt(text, previousIndex)
  if (here === before) {
    return false
  }
  if (!UPPERCASE.test(characterAt(original, here))) {
    return false
  }
  if (!UPPERCASE.test(characterAt(original, before))) {
    return true
  }
  if (nextIndex >= componentEnd) {
    return false
  }
  const after = originalIndexAt(text, nextIndex)
  return after !== here && LOWERCASE.test(characterAt(original, after))
}

function createWord(
  normalized: string,
  start: number,
  end: number,
  codePointLength: number
): PaletteWord {
  // Words split at letter/digit changes, so the first character decides letter-only.
  const isLetterOnly = LETTER.test(characterAt(normalized, start))
  return {
    start,
    end,
    text: normalized.slice(start, end),
    codePointLength,
    isTypoCandidate: isLetterOnly && codePointLength >= PALETTE_TYPO_MIN_LENGTH
  }
}

function splitComponentIntoWords(text: NormalizedText, component: PaletteComponent): PaletteWord[] {
  const words: PaletteWord[] = []
  const normalized = text.normalized
  let start = component.start
  let codePointLength = 1
  let previousIndex = component.start
  let previous = characterAt(normalized, previousIndex)
  for (let index = previousIndex + previous.length; index < component.end;) {
    const current = characterAt(normalized, index)
    const nextIndex = index + current.length
    const classChanged =
      (LETTER.test(previous) && DIGIT.test(current)) ||
      (DIGIT.test(previous) && LETTER.test(current))
    if (classChanged || isCamelBoundary(text, previousIndex, index, nextIndex, component.end)) {
      words.push(createWord(normalized, start, index, codePointLength))
      start = index
      codePointLength = 0
    }
    codePointLength += 1
    previousIndex = index
    previous = current
    index = nextIndex
  }
  words.push(createWord(normalized, start, component.end, codePointLength))
  return words
}

function buildAtom(text: NormalizedText, start: number, end: number): PaletteAtom {
  const normalized = text.normalized
  const components: PaletteComponent[] = []
  let runStart = -1

  for (let index = start; index < end;) {
    const char = characterAt(normalized, index)
    if (isAlphanumeric(char)) {
      if (runStart === -1) {
        runStart = index
      }
    } else if (runStart !== -1) {
      components.push({ start: runStart, end: index, text: normalized.slice(runStart, index) })
      runStart = -1
    }
    index += char.length
  }
  if (runStart !== -1) {
    components.push({ start: runStart, end, text: normalized.slice(runStart, end) })
  }

  return { start, end, components }
}

export type PaletteTextSegments = {
  atoms: PaletteAtom[]
  words: PaletteWord[]
}

export function segmentPaletteText(text: NormalizedText): PaletteTextSegments {
  const normalized = text.normalized
  const atoms: PaletteAtom[] = []
  const words: PaletteWord[] = []
  let start = -1

  for (let index = 0; index <= normalized.length; index += 1) {
    const isSpace = index === normalized.length || normalized[index] === ' '
    if (!isSpace) {
      if (start === -1) {
        start = index
      }
      continue
    }
    if (start !== -1) {
      const atom = buildAtom(text, start, index)
      atoms.push(atom)
      for (const component of atom.components) {
        words.push(...splitComponentIntoWords(text, component))
      }
      start = -1
    }
  }

  return { atoms, words }
}
