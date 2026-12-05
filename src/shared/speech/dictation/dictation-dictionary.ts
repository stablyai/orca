/**
 * A word or phrase dictation should spell `term`'s way, optionally also replacing what the model hears instead.
 * `hint` marks the repo name: it biases recognition and joins its words, but never recases a single word.
 */
export type DictationTerm = { term: string; heardAs?: string; hint?: true }

export const MAX_DICTATION_TERMS = 500
export const MAX_DICTATION_TERM_LENGTH = 100

export type AddDictationAliasesResult =
  | { status: 'added'; terms: DictationTerm[] }
  | { status: 'unchanged' }
  | { status: 'alias_too_long'; maxLength: number }
  | { status: 'limit_exceeded'; remaining: number; maxTerms: number }

function dictationTermKey(term: string, heardAs = ''): string {
  return `${term}\u0000${heardAs}`
}

/** Well-formed, distinct entries only, trimmed and capped; undefined when the value isn't a list. */
export function normalizeDictationTerms(value: unknown): DictationTerm[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const terms: DictationTerm[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    const term: unknown = entry?.term
    const heardAs: unknown = entry?.heardAs
    if (typeof term !== 'string' || !term.trim()) {
      continue
    }
    const spelling = term.trim().slice(0, MAX_DICTATION_TERM_LENGTH)
    const alias =
      typeof heardAs === 'string' ? heardAs.trim().slice(0, MAX_DICTATION_TERM_LENGTH) : ''
    // The same spelling and alias twice is one stored entry.
    const id = dictationTermKey(spelling, alias)
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    terms.push({
      term: spelling,
      ...(alias ? { heardAs: alias } : {})
    })
  }
  return terms.slice(0, MAX_DICTATION_TERMS)
}

export function addDictationAliases(
  terms: readonly DictationTerm[],
  term: string,
  heardAs: string
): AddDictationAliasesResult {
  const spelling = term.trim().slice(0, MAX_DICTATION_TERM_LENGTH)
  if (!spelling) {
    return { status: 'unchanged' }
  }
  const aliases = heardAs
    .split(/[,\r\n]/)
    .map((alias) => alias.trim())
    .filter(Boolean)
  if (aliases.some((alias) => alias.length > MAX_DICTATION_TERM_LENGTH)) {
    return { status: 'alias_too_long', maxLength: MAX_DICTATION_TERM_LENGTH }
  }
  const existing = normalizeDictationTerms(terms) ?? []
  if (aliases.length === 0 && existing.some((entry) => entry.term === spelling)) {
    return { status: 'unchanged' }
  }
  const candidates: DictationTerm[] = aliases.length
    ? aliases.map((alias) => ({ term: spelling, heardAs: alias }))
    : [{ term: spelling }]
  const seen = new Set(existing.map((entry) => dictationTermKey(entry.term, entry.heardAs)))
  const additions: DictationTerm[] = []
  for (const candidate of candidates) {
    const id = dictationTermKey(candidate.term, candidate.heardAs)
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    additions.push(candidate)
  }
  if (additions.length === 0) {
    return { status: 'unchanged' }
  }
  const remaining = Math.max(0, MAX_DICTATION_TERMS - existing.length)
  if (additions.length > remaining) {
    return { status: 'limit_exceeded', remaining, maxTerms: MAX_DICTATION_TERMS }
  }
  return { status: 'added', terms: [...existing, ...additions] }
}

/**
 * The dictionary for a dictation into `repo` (none for a folder workspace): its terms first, so a repo's
 * spelling wins over a personal one, then the personal terms, then its name as a hint unless that's off.
 */
export function dictationTermsFor(
  voice: { dictationTerms?: unknown; dictationRepoNameHint?: boolean } | undefined,
  repo: { dictationTerms?: unknown; displayName?: string } | undefined
): DictationTerm[] {
  const name = repo?.displayName?.trim().slice(0, MAX_DICTATION_TERM_LENGTH)
  return [
    ...(normalizeDictationTerms(repo?.dictationTerms) ?? []),
    ...(normalizeDictationTerms(voice?.dictationTerms) ?? []),
    ...(name && voice?.dictationRepoNameHint !== false ? [{ term: name, hint: true as const }] : [])
  ]
}

/** The distinct spellings an engine that takes a context prompt is told to expect. */
export function dictationVocabulary(terms: readonly DictationTerm[] | undefined): string[] {
  return [...new Set((terms ?? []).map((entry) => entry.term))]
}
