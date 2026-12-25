import {
  MAX_DICTATION_TERMS,
  MAX_DICTATION_TERM_LENGTH,
  normalizeDictationTerms,
  type DictationTerm
} from './dictation-dictionary'

export type DictationImportPreview = {
  terms: DictationTerm[]
  duplicates: number
  invalid: number
  /** Valid new terms left out because the dictionary is full. */
  overCapacity: number
}

/** Parse plain word lists and Wispr Flow CSV. Its two-column rows are misspelling,correction. */
export function previewDictationImport(
  text: string,
  current: readonly DictationTerm[] = []
): DictationImportPreview {
  const rows = parseRows(text)
  const stored = normalizeDictationTerms(current) ?? []
  const seen = new Set(stored.map(dictationImportKey))
  const seenSpellings = new Set(stored.map((entry) => entry.term.toLowerCase()))
  const terms: DictationTerm[] = []
  let duplicates = 0
  let invalid = 0
  for (const { fields, commaColumns } of rows) {
    const values = fields.map((field) => field.trim()).filter(Boolean)
    const candidates: DictationTerm[] =
      commaColumns && values.length === 2
        ? [{ term: values[1]!, heardAs: values[0]! }]
        : values.map((term) => ({ term }))
    for (const candidate of candidates) {
      const term = candidate.term.trim()
      const heardAs = candidate.heardAs?.trim()
      if (
        !term ||
        term.length > MAX_DICTATION_TERM_LENGTH ||
        (heardAs?.length ?? 0) > MAX_DICTATION_TERM_LENGTH
      ) {
        invalid += 1
        continue
      }
      const normalized = { term, ...(heardAs ? { heardAs } : {}) }
      const key = dictationImportKey(normalized)
      // An entry with an alias already teaches its own spelling, so a bare one adds nothing.
      if (seen.has(key) || (!heardAs && seenSpellings.has(term.toLowerCase()))) {
        duplicates += 1
      } else {
        seen.add(key)
        seenSpellings.add(term.toLowerCase())
        terms.push(normalized)
      }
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

function parseRows(text: string): { fields: string[]; commaColumns: boolean }[] {
  const rows: { fields: string[]; commaColumns: boolean }[] = []
  let fields: string[] = []
  let field = ''
  let commaColumns = false
  const finishField = () => {
    fields.push(field)
    field = ''
  }
  const finishRow = () => {
    finishField()
    if (fields.some((value) => value.trim())) {
      rows.push({ fields, commaColumns })
    }
    fields = []
    commaColumns = false
  }
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!
    // A quote opens a CSV field only at its start; elsewhere (6" bolt) or unclosed, it's part of the word.
    const quotedField = character === '"' && !field.trim() ? readQuotedField(text, index) : null
    if (quotedField) {
      field = quotedField.value
      index = quotedField.end - 1
    } else if (character === ',' || character === ';' || character === '\t') {
      // CSV exports put no space after the comma; "Orca, Expo" is a plain list.
      if (character === ',' && text[index + 1] !== ' ') {
        commaColumns = true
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
