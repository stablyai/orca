import {
  MAX_DICTATION_TERMS,
  MAX_DICTATION_TERM_LENGTH,
  normalizeDictationTerms,
  type DictationTerm
} from './dictation-dictionary'

export type DictationImportPreview = {
  terms: DictationTerm[]
  duplicates: number
  /** Entries that are too long, have no letters or digits, miss one side of an arrow, or are whole sentences. */
  invalid: number
  /** Valid new terms left out because the dictionary is full. */
  overCapacity: number
}

type ImportRow = { fields: string[]; isCorrection: boolean }

// Wispr Flow's Dictionary page shows a correction as "misspelling → correction".
const CORRECTION_ARROW_RE = /[^\S\r\n](?:→|->)[^\S\r\n]/u
// An arrow with one side missing, as in "foo →".
const INCOMPLETE_CORRECTION_RE = /^(?:→|->\s)|(?:→|\s->)$/u
const LETTER_OR_DIGIT_RE = /[\p{L}\p{N}]/u
// Four or more words ending in a lowercase one: "Pick up where you left off.", but not "Acme Foods and Sons Inc." or "Acme s. r. o."
const SENTENCE_RE = /^(?:\S+\s+){3,}\p{Ll}[\p{Ll}\p{M}'’]+[.!?]$/u

/**
 * Parses plain word lists, two-column rows of misspelling and correction, and text copied from Wispr Flow's Dictionary
 * page. `removed` holds the keys of entries to leave out, which frees their place for later ones.
 */
export function previewDictationImport(
  text: string,
  current: readonly DictationTerm[] = [],
  removed: ReadonlySet<string> = new Set()
): DictationImportPreview {
  const stored = normalizeDictationTerms(current) ?? []
  const seen = new Set(stored.map(dictationImportKey))
  const seenSpellings = new Set(stored.map((entry) => entry.term.toLowerCase()))
  const bareIndexes = new Map<string, number>()
  const terms: DictationTerm[] = []
  let duplicates = 0
  let invalid = 0
  for (const { fields, isCorrection } of parseRows(text)) {
    const values = fields.map(joinLines).filter(Boolean)
    const candidates: DictationTerm[] =
      isCorrection && values.length === 2
        ? [{ term: values[1]!, heardAs: values[0]! }]
        : values.map((term) => ({ term }))
    for (const candidate of candidates) {
      const { term, heardAs } = candidate
      if (
        !isImportable(term) ||
        INCOMPLETE_CORRECTION_RE.test(term) ||
        (heardAs ? !isImportable(heardAs) : SENTENCE_RE.test(term))
      ) {
        invalid += 1
        continue
      }
      const key = dictationImportKey(candidate)
      if (removed.has(key)) {
        continue
      }
      const spelling = term.toLowerCase()
      // An entry with an alias already teaches its own spelling, so a bare one adds nothing.
      if (seen.has(key) || (!heardAs && seenSpellings.has(spelling))) {
        duplicates += 1
        continue
      }
      seen.add(key)
      seenSpellings.add(spelling)
      const bareIndex = heardAs ? bareIndexes.get(spelling) : undefined
      if (bareIndex !== undefined) {
        terms[bareIndex] = candidate
        bareIndexes.delete(spelling)
        duplicates += 1
        continue
      }
      if (!heardAs) {
        bareIndexes.set(spelling, terms.length)
      }
      terms.push(candidate)
    }
  }
  const remaining = MAX_DICTATION_TERMS - stored.length
  return {
    terms: terms.slice(0, remaining),
    duplicates,
    invalid,
    overCapacity: Math.max(0, terms.length - remaining)
  }
}

function joinLines(field: string): string {
  return field
    .split(/[\r\n]/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ')
}

function isImportable(value: string): boolean {
  return value.length <= MAX_DICTATION_TERM_LENGTH && LETTER_OR_DIGIT_RE.test(value)
}

/** Identity of an entry in the preview: spelling and alias, ignoring case. */
export function dictationImportKey(term: DictationTerm): string {
  return `${term.term.trim().toLowerCase()}\u0000${term.heardAs?.trim().toLowerCase() ?? ''}`
}

/** Reads a CSV field whose opening quote is at `start`; null when it isn't a complete quoted field. */
function readQuotedField(text: string, start: number): { value: string; end: number } | null {
  let value = ''
  for (let index = start + 1; index < text.length; index += 1) {
    if (text[index] !== '"') {
      value += text[index]
    } else if (text[index + 1] === '"') {
      value += '"'
      index += 1
    } else {
      let end = index + 1
      while (text[end] === ' ') {
        end += 1
      }
      return end === text.length || ',;\t\r\n'.includes(text[end]!) ? { value, end } : null
    }
  }
  return null
}

function parseRows(text: string): ImportRow[] {
  // A copied Dictionary page has one entry per line, so commas there belong to the entry ("Acme, Inc.").
  return CORRECTION_ARROW_RE.test(withoutQuotedFields(text))
    ? text.split(/\r\n|\r|\n/).map(parseCopiedLine)
    : parseDelimitedRows(text)
}

/** The text without its quoted CSV fields, which can span lines and whose arrows are plain text. */
function withoutQuotedFields(text: string): string {
  let kept = ''
  let atFieldStart = true
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!
    const quotedField = character === '"' && atFieldStart ? readQuotedField(text, index) : null
    if (quotedField) {
      index = quotedField.end - 1
      continue
    }
    kept += character
    atFieldStart = ',;\t\r\n'.includes(character) || (atFieldStart && character === ' ')
  }
  return kept
}

function parseCopiedLine(line: string): ImportRow {
  const entry = line.trim()
  const arrow = CORRECTION_ARROW_RE.exec(entry)
  return arrow
    ? {
        fields: [entry.slice(0, arrow.index), entry.slice(arrow.index + arrow[0].length)],
        isCorrection: true
      }
    : { fields: [entry], isCorrection: false }
}

function parseDelimitedRows(text: string): ImportRow[] {
  const rows: ImportRow[] = []
  let fields: string[] = []
  let field = ''
  let hasColumns = false
  const finishField = () => {
    fields.push(field)
    field = ''
  }
  const finishRow = () => {
    finishField()
    if (fields.some((value) => value.trim())) {
      rows.push({ fields, isCorrection: hasColumns })
    }
    fields = []
    hasColumns = false
  }
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!
    // A quote opens a CSV field only at its start; elsewhere (6" bolt) or unclosed, it's part of the word.
    const quotedField = character === '"' && !field.trim() ? readQuotedField(text, index) : null
    if (quotedField) {
      field = quotedField.value
      index = quotedField.end - 1
    } else if (character === ',' || character === ';' || character === '\t') {
      // CSV exports put no space after the separator; "Orca, Expo" is a plain list.
      if (character === '\t' || text[index + 1] !== ' ') {
        hasColumns = true
      }
      finishField()
    } else if (character === '\n' || character === '\r') {
      finishRow()
      if (character === '\r' && text[index + 1] === '\n') {
        index += 1
      }
    } else {
      field += character
    }
  }
  finishRow()
  return rows
}
