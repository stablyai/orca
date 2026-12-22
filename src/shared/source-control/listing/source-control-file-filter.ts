import { isClipboardTextByteLengthOverLimit } from '../../clipboard/clipboard-text'
import {
  compileFilterRule,
  matchesCompiledFilterRule,
  normalizeSourceControlFilterPath,
  prepareCandidatePath,
  type CompiledFilterRule,
  type PreparedCandidatePath
} from './source-control-glob-matcher'
import { splitSourceControlFilterPatterns } from './source-control-glob-parser'

export { normalizeSourceControlFilterPath, splitSourceControlFilterPatterns }

export const SOURCE_CONTROL_FILE_FILTER_QUERY_MAX_BYTES = 2 * 1024

export type SourceControlFileFilterMode = 'include' | 'exclude'

export type SourceControlFileFilterInput = {
  query: string
  mode?: SourceControlFileFilterMode
  excludePattern?: string
  excludeEnabled?: boolean
}

export type SourceControlPathEntry = {
  path: string
}

export type SourceControlFileFilterState = {
  /** Normalized primary query string (empty when blank or too large). */
  normalizedFilter: string
  /** Normalized persistent exclude pattern (empty when blank, disabled, or too large). */
  normalizedExclude: string
  /** True when any include or active exclude rule is currently filtering results. */
  isActive: boolean
  /** True when query or exclude pattern exceeds the safe byte limit. */
  tooLarge: boolean
  /** Canonical signature that changes whenever the effective filter changes. */
  signature: string
  queryRuleCount: number
  excludeRuleCount: number
  mode: SourceControlFileFilterMode
  readonly _queryRules: readonly CompiledFilterRule[]
  readonly _excludeRules: readonly CompiledFilterRule[]
}

export function isSourceControlFileFilterQueryTooLarge(
  query: string,
  maxBytes = SOURCE_CONTROL_FILE_FILTER_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

function compileRuleList(pattern: string): CompiledFilterRule[] {
  const compiled: CompiledFilterRule[] = []
  for (const token of splitSourceControlFilterPatterns(pattern)) {
    const rule = compileFilterRule(token)
    if (rule) {
      compiled.push(rule)
    }
  }
  return compiled
}

/** Evaluates exclude rules in order: normal rules hide, `!rule` re-includes an exception. */
function isExcludedByRuleList(
  candidate: PreparedCandidatePath,
  rules: readonly CompiledFilterRule[]
): boolean {
  let excluded = false
  for (const rule of rules) {
    if (matchesCompiledFilterRule(candidate, rule)) {
      excluded = !rule.negated
    }
  }
  return excluded
}

function matchesQueryRuleList(
  candidate: PreparedCandidatePath,
  rules: readonly CompiledFilterRule[],
  mode: SourceControlFileFilterMode
): boolean {
  if (rules.length === 0) {
    return true
  }
  if (mode === 'exclude') {
    return !isExcludedByRuleList(candidate, rules)
  }

  let hasPositiveRule = false
  let matchedPositive = false
  for (const rule of rules) {
    if (!rule.negated) {
      hasPositiveRule = true
      if (!matchedPositive && matchesCompiledFilterRule(candidate, rule)) {
        matchedPositive = true
      }
    }
  }
  if (hasPositiveRule && !matchedPositive) {
    return false
  }
  for (const rule of rules) {
    if (rule.negated && matchesCompiledFilterRule(candidate, rule)) {
      return false
    }
  }
  return true
}

export function createSourceControlFileFilterState(
  input: string | SourceControlFileFilterInput
): SourceControlFileFilterState {
  const normalizedInput: SourceControlFileFilterInput =
    typeof input === 'string' ? { query: input } : input
  const query = normalizedInput.query ?? ''
  const mode: SourceControlFileFilterMode = normalizedInput.mode ?? 'include'
  const excludeEnabled = normalizedInput.excludeEnabled !== false
  const excludePattern = excludeEnabled ? (normalizedInput.excludePattern ?? '') : ''

  if (
    isSourceControlFileFilterQueryTooLarge(query) ||
    isSourceControlFileFilterQueryTooLarge(excludePattern)
  ) {
    return {
      normalizedFilter: '',
      normalizedExclude: '',
      isActive: false,
      tooLarge: true,
      signature: 'too-large',
      queryRuleCount: 0,
      excludeRuleCount: 0,
      mode,
      _queryRules: [],
      _excludeRules: []
    }
  }

  const trimmedQuery = query.trim()
  const trimmedExclude = excludePattern.trim()
  const queryRules = trimmedQuery ? compileRuleList(trimmedQuery) : []
  const excludeRules = trimmedExclude ? compileRuleList(trimmedExclude) : []
  const normalizedFilter = queryRules.length > 0 ? trimmedQuery.toLowerCase() : ''
  const normalizedExclude = excludeRules.length > 0 ? trimmedExclude.toLowerCase() : ''
  const isActive = queryRules.length > 0 || excludeRules.length > 0

  return {
    normalizedFilter,
    normalizedExclude,
    isActive,
    tooLarge: false,
    signature: isActive ? `${mode}\0${normalizedFilter}\0${normalizedExclude}` : '',
    queryRuleCount: queryRules.length,
    excludeRuleCount: excludeRules.length,
    mode,
    _queryRules: queryRules,
    _excludeRules: excludeRules
  }
}

export function matchesSourceControlFileFilter(
  rawPath: string,
  filter: SourceControlFileFilterState
): boolean {
  if (filter.tooLarge) {
    return false
  }
  if (!filter.isActive) {
    return true
  }
  const candidate = prepareCandidatePath(rawPath)
  if (filter._excludeRules.length > 0 && isExcludedByRuleList(candidate, filter._excludeRules)) {
    return false
  }
  if (
    filter._queryRules.length > 0 &&
    !matchesQueryRuleList(candidate, filter._queryRules, filter.mode)
  ) {
    return false
  }
  return true
}

export function filterSourceControlPathEntries<T extends SourceControlPathEntry>(
  entries: T[],
  filter: SourceControlFileFilterState
): T[] {
  if (filter.tooLarge) {
    return []
  }
  if (!filter.isActive) {
    return entries
  }
  return entries.filter((entry) => matchesSourceControlFileFilter(entry.path, filter))
}
