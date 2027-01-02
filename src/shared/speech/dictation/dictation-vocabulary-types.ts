export const DICTATION_VOCABULARY_SCHEMA_VERSION = 1 as const

export const DEFAULT_DICTATION_VOCABULARY_LIMIT = 150
export const MAX_DICTATION_VOCABULARY_LIMIT = 200
export const DICTATION_VOCABULARY_TTL_MS = 5 * 60 * 1000

type DictationVocabularySource = 'manual' | 'workspace'

/** Exact identifier spelling alongside normalized spoken aliases, without paths or source text. */
export type DictationVocabularyEntry = {
  term: string
  aliases: string[]
  source: DictationVocabularySource
}

/** Provider-neutral vocabulary snapshot scoped to one worktree for built-in and external dictation. */
export type DictationVocabularySnapshot = {
  schemaVersion: typeof DICTATION_VOCABULARY_SCHEMA_VERSION
  worktreeId: string | null
  repoId: string | null
  revision: string
  generatedAt: string
  expiresAt: string
  shared: boolean
  entries: DictationVocabularyEntry[]
}

export type WorkspaceSymbolCandidate = {
  term: string
  score: number
}

/** Owner-side symbol scan result with completion flag so callers never cache aborted scans. */
export type DictationWorkspaceSymbolsResult = {
  candidates: WorkspaceSymbolCandidate[]
  completed: boolean
}

export function clampDictationVocabularyLimit(limit: number | undefined): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) {
    return DEFAULT_DICTATION_VOCABULARY_LIMIT
  }
  const rounded = Math.floor(limit)
  if (rounded < 1) {
    return 1
  }
  return Math.min(rounded, MAX_DICTATION_VOCABULARY_LIMIT)
}
