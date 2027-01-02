import { MAX_DICTATION_TERM_LENGTH, type DictationTerm } from './dictation-dictionary'
import { generateSpokenAliases } from './dictation-symbol-extractor'
import {
  clampDictationVocabularyLimit,
  DICTATION_VOCABULARY_SCHEMA_VERSION,
  type DictationVocabularyEntry,
  type WorkspaceSymbolCandidate
} from './dictation-vocabulary-types'

const KEY_WORD_RE = /[\p{L}\p{M}\p{N}#+@$&]+/gu

/** Mirrors dictation-term-spelling wordKey so manual and workspace entries collide on identical spoken keys. */
function normalizeVocabularyKey(text: string): string {
  return (text.normalize('NFKC').toLowerCase().match(KEY_WORD_RE) ?? []).join('')
}

function normalizeAlias(alias: string): string {
  return alias.trim().slice(0, MAX_DICTATION_TERM_LENGTH).toLowerCase()
}

function addUniqueAliases(
  target: string[],
  candidates: readonly string[],
  termLower: string
): void {
  const seen = new Set(target)
  for (const raw of candidates) {
    const normalized = normalizeAlias(raw)
    if (!normalized || normalized === termLower || seen.has(normalized)) {
      continue
    }
    seen.add(normalized)
    target.push(normalized)
  }
}

function registerClaimedKeys(claimed: Set<string>, term: string, aliases: readonly string[]): void {
  const termKey = normalizeVocabularyKey(term)
  if (termKey) {
    claimed.add(termKey)
  }
  for (const alias of aliases) {
    const aliasKey = normalizeVocabularyKey(alias)
    if (aliasKey) {
      claimed.add(aliasKey)
    }
  }
}

function hasClaimedKey(
  claimed: ReadonlySet<string>,
  term: string,
  aliases: readonly string[]
): boolean {
  const termKey = normalizeVocabularyKey(term)
  if (termKey && claimed.has(termKey)) {
    return true
  }
  return aliases.some((alias) => {
    const aliasKey = normalizeVocabularyKey(alias)
    return Boolean(aliasKey && claimed.has(aliasKey))
  })
}

/**
 * Merges manual dictation terms (strict precedence) with ranked workspace symbols into bounded entries.
 * Manual entries always appear first and block conflicting inferred spellings or spoken aliases.
 */
export function buildDictationVocabularyEntries({
  manualTerms,
  workspaceCandidates,
  limit
}: {
  manualTerms: readonly DictationTerm[]
  workspaceCandidates: readonly WorkspaceSymbolCandidate[]
  limit?: number
}): DictationVocabularyEntry[] {
  const boundedLimit = clampDictationVocabularyLimit(limit)
  const manualByTerm = new Map<string, string[]>()
  for (const entry of manualTerms) {
    if (entry.hint) {
      continue
    }
    const term = entry.term.trim().slice(0, MAX_DICTATION_TERM_LENGTH)
    if (!term) {
      continue
    }
    let aliases = manualByTerm.get(term)
    if (!aliases) {
      aliases = []
      manualByTerm.set(term, aliases)
    }
    if (entry.heardAs) {
      addUniqueAliases(aliases, [entry.heardAs], term.toLowerCase())
    }
  }

  const entries: DictationVocabularyEntry[] = []
  const claimedKeys = new Set<string>()
  for (const [term, aliases] of manualByTerm) {
    addUniqueAliases(aliases, generateSpokenAliases(term), term.toLowerCase())
    registerClaimedKeys(claimedKeys, term, aliases)
    entries.push({ term, aliases, source: 'manual' })
    if (entries.length >= boundedLimit) {
      return entries
    }
  }

  const sortedCandidates = [...workspaceCandidates].sort(
    (left, right) =>
      right.score - left.score || (left.term < right.term ? -1 : left.term > right.term ? 1 : 0)
  )
  for (const candidate of sortedCandidates) {
    if (entries.length >= boundedLimit) {
      break
    }
    const term = candidate.term.trim().slice(0, MAX_DICTATION_TERM_LENGTH)
    if (!term) {
      continue
    }
    const aliases = generateSpokenAliases(term)
    if (hasClaimedKey(claimedKeys, term, aliases)) {
      continue
    }
    registerClaimedKeys(claimedKeys, term, aliases)
    entries.push({ term, aliases, source: 'workspace' })
  }

  return entries
}

/**
 * Combines manual DictationTerms with workspace vocabulary entries for Orca's built-in dictation pipeline.
 * Workspace entries carry `hint: true` with explicit spoken `heardAs` aliases so exact spoken phrases
 * resolve to the active workspace's casing without triggering near-miss rewrites on ordinary words.
 */
export function mergeDictationTermsWithWorkspaceVocabulary(
  manualTerms: readonly DictationTerm[],
  vocabularyEntries: readonly DictationVocabularyEntry[]
): DictationTerm[] {
  const nonHintManual: DictationTerm[] = []
  const hintManual: DictationTerm[] = []
  const claimedKeys = new Set<string>()

  for (const entry of manualTerms) {
    if (entry.hint) {
      hintManual.push(entry)
      continue
    }
    nonHintManual.push(entry)
    const aliases = [
      ...(entry.heardAs ? [entry.heardAs] : []),
      ...generateSpokenAliases(entry.term)
    ]
    registerClaimedKeys(claimedKeys, entry.term, aliases)
  }

  const workspaceTerms: DictationTerm[] = []
  for (const entry of vocabularyEntries) {
    if (entry.source !== 'workspace') {
      continue
    }
    if (hasClaimedKey(claimedKeys, entry.term, entry.aliases)) {
      continue
    }
    registerClaimedKeys(claimedKeys, entry.term, entry.aliases)
    if (entry.aliases.length > 0) {
      for (const alias of entry.aliases) {
        workspaceTerms.push({ term: entry.term, heardAs: alias, hint: true })
      }
    } else {
      workspaceTerms.push({ term: entry.term, hint: true })
    }
  }

  return [...nonHintManual, ...workspaceTerms, ...hintManual]
}

/** Canonical digest payload so revision changes deterministically whenever scope or entries change. */
export function serializeVocabularyForRevision(
  scope: { worktreeId: string | null; repoId: string | null; shared: boolean },
  entries: readonly DictationVocabularyEntry[]
): string {
  const canonicalEntries = [...entries]
    .map((entry) => ({
      source: entry.source,
      term: entry.term,
      aliases: [...entry.aliases].sort()
    }))
    .sort((left, right) =>
      left.source !== right.source
        ? left.source < right.source
          ? -1
          : 1
        : left.term < right.term
          ? -1
          : left.term > right.term
            ? 1
            : 0
    )
  return JSON.stringify({
    schemaVersion: DICTATION_VOCABULARY_SCHEMA_VERSION,
    worktreeId: scope.worktreeId,
    repoId: scope.repoId,
    shared: scope.shared,
    entries: canonicalEntries
  })
}
