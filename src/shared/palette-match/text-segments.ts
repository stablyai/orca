import type { NormalizedText } from './normalized-text'

/** A maximal alphanumeric run inside an atom, e.g. `08` in `2026-08-13`. */
export type PaletteComponent = { start: number; end: number; text: string }

/** A component further split at letter/digit and camelCase boundaries. */
export type PaletteWord = { start: number; end: number; text: string }

/**
 * A whitespace-delimited chunk. Separator normalization is scoped to one atom so
 * a compact query can never join characters from two of them.
 */
export type PaletteAtom = {
  start: number
  end: number
  components: PaletteComponent[]
  compact: string
  compactOffsets: Int32Array
}

const ALPHANUMERIC = /[\p{L}\p{N}]/u
const LETTER = /\p{L}/u
const DIGIT = /\p{N}/u
const UPPERCASE = /\p{Lu}/u

function isAlphanumeric(char: string): boolean {
  return ALPHANUMERIC.test(char)
}

function characterAt(text: string, index: number): string {
  const point = text.codePointAt(index)
  return point === undefined ? '' : String.fromCodePoint(point)
}

function originalIndexAt(text: NormalizedText, index: number): number {
  return text.starts ? text.starts[index] : index
}

function isCamelBoundary(text: NormalizedText, index: number, previousIndex: number): boolean {
  if (index <= 0) {
    return false
  }
  const original = text.original
  const here = originalIndexAt(text, index)
  const before = originalIndexAt(text, previousIndex)
  if (here === before) {
    return false
  }
  return (
    UPPERCASE.test(characterAt(original, here)) && !UPPERCASE.test(characterAt(original, before))
  )
}

function splitComponentIntoWords(text: NormalizedText, component: PaletteComponent): PaletteWord[] {
  const words: PaletteWord[] = []
  const normalized = text.normalized
  let start = component.start
  let previousIndex = start
  let previous = characterAt(normalized, start)
  for (let index = start + previous.length; index < component.end;) {
    const current = characterAt(normalized, index)
    const classChanged =
      (LETTER.test(previous) && DIGIT.test(current)) ||
      (DIGIT.test(previous) && LETTER.test(current))
    if (classChanged || isCamelBoundary(text, index, previousIndex)) {
      words.push({ start, end: index, text: normalized.slice(start, index) })
      start = index
    }
    previousIndex = index
    previous = current
    index += current.length
  }
  words.push({ start, end: component.end, text: normalized.slice(start, component.end) })
  return words
}

function buildAtom(text: NormalizedText, start: number, end: number): PaletteAtom {
  const normalized = text.normalized
  const components: PaletteComponent[] = []
  let compact = ''
  const compactOffsets: number[] = []
  let runStart = -1

  for (let index = start; index <= end;) {
    const character = index < end ? characterAt(normalized, index) : ''
    const inRun = character !== '' && isAlphanumeric(character)
    if (inRun) {
      if (runStart === -1) {
        runStart = index
      }
      compact += character
      for (let unit = 0; unit < character.length; unit += 1) {
        compactOffsets.push(index + unit)
      }
    } else if (runStart !== -1) {
      components.push({ start: runStart, end: index, text: normalized.slice(runStart, index) })
      runStart = -1
    }
    index += character.length || 1
  }

  return { start, end, components, compact, compactOffsets: Int32Array.from(compactOffsets) }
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
