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
}

/** Parse plain word lists and Wispr Flow CSV. Its two-column rows are misspelling,correction. */
export function previewDictationImport(
  text: string,
  current: readonly DictationTerm[] = []
): DictationImportPreview {
  const rows = parseRows(text)
  const seen = new Set((normalizeDictationTerms(current) ?? []).map(termKey))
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
      const key = termKey(normalized)
      if (seen.has(key)) {
        duplicates += 1
      } else {
        seen.add(key)
        terms.push(normalized)
      }
    }
  }
  const remaining = Math.max(
    0,
    MAX_DICTATION_TERMS - (normalizeDictationTerms(current)?.length ?? 0)
  )
  return {
    terms: terms.slice(0, remaining),
    duplicates,
    invalid: invalid + Math.max(0, terms.length - remaining)
  }
}

function termKey(term: DictationTerm): string {
  return `${term.term.trim().toLocaleLowerCase()}\u0000${term.heardAs?.trim().toLocaleLowerCase() ?? ''}`
}

function parseRows(text: string): { fields: string[]; commaColumns: boolean }[] {
  const rows: { fields: string[]; commaColumns: boolean }[] = []
  let fields: string[] = []
  let field = ''
  let quoted = false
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
    if (character === '"') {
      if (quoted && text[index + 1] === '"') {
        field += '"'
        index += 1
      } else {
        quoted = !quoted
      }
    } else if (!quoted && (character === ',' || character === ';' || character === '\t')) {
      if (character === ',') {
        commaColumns = true
      }
      finishField()
    } else if (!quoted && (character === '\n' || character === '\r')) {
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
