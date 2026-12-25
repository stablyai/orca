import {
  AI_VAULT_AGENTS,
  AI_VAULT_SCOPE_PATHS_MAX_COUNT,
  AI_VAULT_SEARCH_SORTS,
  type AiVaultAgent,
  type AiVaultSearchSort
} from '../contracts/ai-vault-types'
import { resolveSessionSearchLimit } from './ai-vault-search-limit'
import type { AiVaultSearchScopeIdentity } from './ai-vault-search-scope'
import type { AiVaultSearchRequest } from './ai-vault-search-types'
import {
  AI_VAULT_SEARCH_NAMED_SESSIONS_MAX,
  AI_VAULT_TITLE_FIT,
  type AiVaultSearchNamedSession
} from './ai-vault-search-title-match'
import { isPlainRecord } from '../../validation/plain-record'

const VALID_AGENTS: ReadonlySet<string> = new Set<string>(AI_VAULT_AGENTS)
const VALID_SORTS: ReadonlySet<string> = new Set<string>(AI_VAULT_SEARCH_SORTS)
const TITLE_FITS = Object.values(AI_VAULT_TITLE_FIT)
const ISO_DATETIME_WITH_OFFSET_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-](\d{2}):(\d{2}))$/

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
    return leap ? 29 : 28
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31
}

// Hosts compare `since` as text against UTC `toISOString()` timestamps, which keep
// milliseconds only; a dropped sub-millisecond remainder rounds up so no earlier session gets in.
function sinceAsStoredInstant(since: string): string {
  const match = ISO_DATETIME_WITH_OFFSET_RE.exec(since)
  if (!match) {
    throw new Error('Invalid search filter timestamp.')
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  const frac = match[7] ?? ''
  const offsetHour = match[9] !== undefined ? Number(match[9]) : 0
  const offsetMinute = match[10] !== undefined ? Number(match[10]) : 0
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHour > 23 ||
    offsetMinute > 59
  ) {
    throw new Error('Invalid search filter timestamp.')
  }
  const parsed = Date.parse(since)
  if (!Number.isFinite(parsed)) {
    throw new Error('Invalid search filter timestamp.')
  }
  const subMillisecond = frac.slice(3)
  const cutoffMs = parsed + (/[1-9]/.test(subMillisecond) ? 1 : 0)
  return new Date(cutoffMs).toISOString()
}

function copyCheckedStrings(
  value: unknown,
  check: (item: string) => boolean,
  errorMessage: string,
  maxLength = Number.POSITIVE_INFINITY
): string[] {
  if (!Array.isArray(value) || value.length > maxLength) {
    throw new Error(errorMessage)
  }
  const copied: string[] = []
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) {
      throw new Error(errorMessage)
    }
    const item = value[i]
    if (typeof item !== 'string' || !check(item)) {
      throw new Error(errorMessage)
    }
    copied.push(item)
  }
  return copied
}

function parseFilters(raw: unknown): NonNullable<AiVaultSearchRequest['filters']> {
  if (!isPlainRecord(raw)) {
    throw new Error('Invalid search filters.')
  }
  const filters: NonNullable<AiVaultSearchRequest['filters']> = {}
  if (raw.agents !== undefined) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: VALID_AGENTS checks membership in AI_VAULT_AGENTS.
    filters.agents = copyCheckedStrings(
      raw.agents,
      (agent) => VALID_AGENTS.has(agent),
      'Invalid search agents filter.'
    ) as AiVaultAgent[]
  }
  if (raw.scopePaths !== undefined) {
    filters.scopePaths = copyCheckedStrings(
      raw.scopePaths,
      (path) => path.length >= 1 && path.length <= 4096,
      'Invalid search scopePaths filter.',
      AI_VAULT_SCOPE_PATHS_MAX_COUNT
    )
  }
  if (raw.since !== undefined) {
    if (typeof raw.since !== 'string') {
      throw new Error('Invalid search since filter.')
    }
    filters.since = sinceAsStoredInstant(raw.since)
  }
  if (raw.sort !== undefined) {
    if (typeof raw.sort !== 'string' || !VALID_SORTS.has(raw.sort)) {
      throw new Error('Invalid search sort filter.')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: VALID_SORTS checks membership in AI_VAULT_SEARCH_SORTS.
    filters.sort = raw.sort as AiVaultSearchSort
  }
  if (raw.excludeBackgroundRuns !== undefined) {
    if (typeof raw.excludeBackgroundRuns !== 'boolean') {
      throw new Error('Invalid search excludeBackgroundRuns filter.')
    }
    filters.excludeBackgroundRuns = raw.excludeBackgroundRuns
  }
  return filters
}

function parseNamedSessions(raw: unknown): AiVaultSearchNamedSession[] {
  if (!Array.isArray(raw) || raw.length > AI_VAULT_SEARCH_NAMED_SESSIONS_MAX) {
    throw new Error('Invalid search namedSessions.')
  }
  return raw.map((entry: unknown) => {
    if (
      !isPlainRecord(entry) ||
      typeof entry.agent !== 'string' ||
      entry.agent.length < 1 ||
      entry.agent.length > 64 ||
      typeof entry.sessionId !== 'string' ||
      entry.sessionId.length < 1 ||
      entry.sessionId.length > 512
    ) {
      throw new Error('Invalid search namedSessions.')
    }
    if (entry.fit === undefined) {
      return { agent: entry.agent, sessionId: entry.sessionId }
    }
    const fit = TITLE_FITS.find((value) => value === entry.fit)
    if (fit === undefined) {
      throw new Error('Invalid search namedSessions.')
    }
    return { agent: entry.agent, sessionId: entry.sessionId, fit }
  })
}

function parseWithin(raw: unknown): AiVaultSearchScopeIdentity {
  if (!isPlainRecord(raw)) {
    throw new Error('Invalid search scope identity.')
  }
  if (
    raw.kind === 'workspace' &&
    typeof raw.worktreeId === 'string' &&
    raw.worktreeId.length >= 1 &&
    raw.worktreeId.length <= 8192
  ) {
    return { kind: 'workspace', worktreeId: raw.worktreeId }
  }
  if (
    raw.kind === 'project' &&
    typeof raw.projectKey === 'string' &&
    raw.projectKey.length >= 1 &&
    raw.projectKey.length <= 1024
  ) {
    return { kind: 'project', projectKey: raw.projectKey }
  }
  throw new Error('Invalid search scope identity.')
}

/**
 * Zod-free equivalent of `AiVaultSearchRequestSchema.parse` for the lean scanner child process so
 * it never loads Zod (~12 MB RSS) during startup, scanning, or background indexing.
 */
export function parseAiVaultSearchRequest(raw: unknown): AiVaultSearchRequest {
  if (!isPlainRecord(raw) || typeof raw.query !== 'string') {
    throw new Error('Invalid search request.')
  }
  const result: AiVaultSearchRequest = { query: raw.query }
  if (raw.scope !== undefined) {
    if (raw.scope !== 'conversation' && raw.scope !== 'all') {
      throw new Error('Invalid search scope.')
    }
    result.scope = raw.scope
  }
  if (raw.freshness !== undefined) {
    if (raw.freshness !== 'indexed' && raw.freshness !== 'wait-until-current') {
      throw new Error('Invalid search freshness.')
    }
    result.freshness = raw.freshness
  }
  if (raw.limit !== undefined && (typeof raw.limit !== 'number' || !Number.isFinite(raw.limit))) {
    throw new Error('Invalid search limit.')
  }
  result.limit = resolveSessionSearchLimit(typeof raw.limit === 'number' ? raw.limit : undefined)
  if (raw.cursor !== undefined) {
    if (typeof raw.cursor !== 'string') {
      throw new Error('Invalid search cursor.')
    }
    result.cursor = raw.cursor
  }
  if (raw.filters !== undefined) {
    result.filters = parseFilters(raw.filters)
  }
  if (raw.supportedAgents !== undefined) {
    result.supportedAgents = copyCheckedStrings(
      raw.supportedAgents,
      () => true,
      'Invalid supportedAgents filter.'
    )
  }
  if (raw.supportsQoderHistory !== undefined) {
    if (typeof raw.supportsQoderHistory !== 'boolean') {
      throw new Error('Invalid supportsQoderHistory flag.')
    }
    result.supportsQoderHistory = raw.supportsQoderHistory
  }
  if (raw.supportsJcodeHistory !== undefined) {
    if (typeof raw.supportsJcodeHistory !== 'boolean') {
      throw new Error('Invalid supportsJcodeHistory flag.')
    }
    result.supportsJcodeHistory = raw.supportsJcodeHistory
  }
  if (raw.within !== undefined) {
    result.within = parseWithin(raw.within)
  }
  if (raw.namedSessions !== undefined) {
    result.namedSessions = parseNamedSessions(raw.namedSessions)
  }
  if (raw.titles !== undefined) {
    if (typeof raw.titles !== 'boolean') {
      throw new Error('Invalid titles flag.')
    }
    result.titles = raw.titles
  }
  if (raw.debug !== undefined) {
    if (typeof raw.debug !== 'boolean') {
      throw new Error('Invalid debug flag.')
    }
    result.debug = raw.debug
  }
  if (result.within !== undefined && (result.filters?.scopePaths ?? []).length > 0) {
    throw new Error('A search carries either a scope identity or explicit scope paths, not both')
  }
  return result
}
