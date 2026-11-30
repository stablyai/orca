import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Recorded opt-in precedes indexer construction, database open or transcript reads. Immutable indexers have no paused state; policy changes close/reconstruct them (session-search-instance.ts). */
export type AiVaultSearchSettings = {
  enabled: boolean
  /** null = all history; otherwise only transcripts modified within this many days. */
  historyDays: number | null
  /** Agent session ids kept out of the index; set from Orca's own settings, never by an agent RPC. */
  excludedSessionIds: string[]
  /** Lowercase hex SHA-256 of words that are redacted before storage; the words themselves are never kept. */
  neverIndexSha256: string[]
}

export const DEFAULT_AI_VAULT_SEARCH_SETTINGS: AiVaultSearchSettings = {
  enabled: false,
  historyDays: null,
  excludedSessionIds: [],
  neverIndexSha256: []
}

const HISTORY_DAYS_MAX = 3_650
const PRIVACY_LIST_MAX = 1_000
const SESSION_ID_MAX_LENGTH = 200
const SHA256_HEX = /^[0-9a-f]{64}$/

export const AiVaultSearchSettingsSchema: z.ZodType<AiVaultSearchSettings> = lazyZodSchema(() =>
  z.object({
    enabled: z.boolean(),
    historyDays: z.number().int().positive().max(HISTORY_DAYS_MAX).nullable(),
    excludedSessionIds: z.array(z.string().min(1).max(SESSION_ID_MAX_LENGTH)).max(PRIVACY_LIST_MAX),
    neverIndexSha256: z.array(z.string().regex(SHA256_HEX)).max(PRIVACY_LIST_MAX)
  })
)

export function normalizeAiVaultSearchHistoryDays(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null
  }
  // Normalize fractional days consistently: floor-to-zero cannot mean all history on one side and now on another.
  const days = Math.floor(value)
  return days <= 0 ? null : Math.min(HISTORY_DAYS_MAX, days)
}

/** Sorted and deduplicated so the same list always compares equal; malformed entries are dropped. */
function normalizePrivacyList(value: unknown, keep: (entry: string) => string | null): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  const kept = new Set<string>()
  for (const entry of value) {
    const normalized = typeof entry === 'string' ? keep(entry) : null
    if (normalized !== null) {
      kept.add(normalized)
    }
  }
  return [...kept].toSorted().slice(0, PRIVACY_LIST_MAX)
}

function normalizeSessionId(entry: string): string | null {
  const id = entry.trim()
  return id.length > 0 && id.length <= SESSION_ID_MAX_LENGTH ? id : null
}

function normalizeSha256(entry: string): string | null {
  const hash = entry.trim().toLowerCase()
  return SHA256_HEX.test(hash) ? hash : null
}

/** Sanitize unknown stored profiles, including missing fields and values no supported version wrote. */
export function resolveAiVaultSearchSettings(
  settings: { aiVaultSearch?: unknown } | null | undefined
): AiVaultSearchSettings {
  const raw = settings?.aiVaultSearch
  if (typeof raw !== 'object' || raw === null) {
    return { ...DEFAULT_AI_VAULT_SEARCH_SETTINGS }
  }
  return {
    enabled: 'enabled' in raw && raw.enabled === true,
    historyDays: normalizeAiVaultSearchHistoryDays('historyDays' in raw ? raw.historyDays : null),
    excludedSessionIds: normalizePrivacyList(
      'excludedSessionIds' in raw ? raw.excludedSessionIds : null,
      normalizeSessionId
    ),
    neverIndexSha256: normalizePrivacyList(
      'neverIndexSha256' in raw ? raw.neverIndexSha256 : null,
      normalizeSha256
    )
  }
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry === b[index])
}

export function sameAiVaultSearchSettings(
  a: AiVaultSearchSettings,
  b: AiVaultSearchSettings
): boolean {
  return (
    a.enabled === b.enabled &&
    a.historyDays === b.historyDays &&
    sameList(a.excludedSessionIds, b.excludedSessionIds) &&
    sameList(a.neverIndexSha256, b.neverIndexSha256)
  )
}

/** Filter unchanged policies here; every owning host otherwise closes/reconstructs its index on apply. */
export function changedAiVaultSearchSettings(
  before: { aiVaultSearch?: unknown } | null | undefined,
  after: { aiVaultSearch?: unknown } | null | undefined
): AiVaultSearchSettings | null {
  const next = resolveAiVaultSearchSettings(after)
  return sameAiVaultSearchSettings(resolveAiVaultSearchSettings(before), next) ? null : next
}
