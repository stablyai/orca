// Shared readable diffing and error type for the switch-on layout cache oracle.

import { sameJson, stableJson } from './persistence/workspace-layout-load-report'

export const LAYOUT_CACHE_ORACLE_ENV = 'ORCA_LAYOUT_CACHE_ORACLE'
export const LAYOUT_CACHE_ORACLE_LOG_ENV = 'ORCA_LAYOUT_CACHE_ORACLE_LOG'

/** Skip oracle recomputes on large synthetic fleets so perf contracts and lane budgets hold. */
export const MAX_LAYOUT_CACHE_ORACLE_WORKSPACES = 64

const MAX_VALUE_CHARS = 240

export class LayoutCacheOracleError extends Error {
  readonly isLayoutCacheOracleError = true

  constructor(message: string) {
    super(message)
    this.name = 'LayoutCacheOracleError'
  }
}

export function isLayoutCacheOracleError(error: unknown): error is LayoutCacheOracleError {
  return (
    error instanceof LayoutCacheOracleError ||
    (typeof error === 'object' &&
      error !== null &&
      'isLayoutCacheOracleError' in error &&
      error.isLayoutCacheOracleError === true)
  )
}

function preview(value: unknown): string {
  const serialized = value === undefined ? 'undefined' : stableJson(value)
  return serialized.length > MAX_VALUE_CHARS
    ? `${serialized.slice(0, MAX_VALUE_CHARS)}...(${serialized.length} chars)`
    : serialized
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function childPath(base: string, key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
    ? `${base}.${key}`
    : `${base}[${JSON.stringify(key)}]`
}

/** Readable field-level diffs between an incremental result and a full recompute; empty when equal. */
export function diffJsonValues(
  rootPath: string,
  actual: unknown,
  expected: unknown,
  maxDiffs = 8
): string[] {
  if (sameJson(actual, expected)) {
    return []
  }
  const diffs: string[] = []
  const visit = (path: string, left: unknown, right: unknown): void => {
    if (diffs.length >= maxDiffs || sameJson(left, right)) {
      return
    }
    if (Array.isArray(left) && Array.isArray(right)) {
      if (left.length !== right.length) {
        diffs.push(
          `${path}.length: incremental ${left.length} != full ${right.length} (incremental=${preview(left)}, full=${preview(right)})`
        )
        return
      }
      for (let i = 0; i < left.length && diffs.length < maxDiffs; i++) {
        visit(`${path}[${i}]`, left[i], right[i])
      }
      return
    }
    if (isPlainRecord(left) && isPlainRecord(right)) {
      const keys = new Set([...Object.keys(left), ...Object.keys(right)])
      for (const key of keys) {
        if (diffs.length >= maxDiffs) {
          return
        }
        const av = left[key]
        const bv = right[key]
        if (av === undefined && bv === undefined) {
          continue
        }
        if (av === undefined || bv === undefined) {
          diffs.push(`${childPath(path, key)}: incremental ${preview(av)} != full ${preview(bv)}`)
          continue
        }
        visit(childPath(path, key), av, bv)
      }
      return
    }
    diffs.push(`${path}: incremental ${preview(left)} != full ${preview(right)}`)
  }
  visit(rootPath, actual, expected)
  return diffs
}

export function diffStringOrder(
  path: string,
  actual: readonly string[],
  expected: readonly string[]
): string | null {
  if (actual.length === expected.length && actual.every((item, i) => item === expected[i])) {
    return null
  }
  return `${path}: incremental order ${preview(actual)} != full order ${preview(expected)}`
}

export function diffStringSets(
  path: string,
  actual: Iterable<string>,
  expected: Iterable<string>
): string | null {
  const actualSet = new Set(actual)
  const expectedSet = new Set(expected)
  const extra = [...actualSet].filter((item) => !expectedSet.has(item))
  const missing = [...expectedSet].filter((item) => !actualSet.has(item))
  if (extra.length === 0 && missing.length === 0) {
    return null
  }
  const parts: string[] = []
  if (extra.length > 0) {
    parts.push(`extra in incremental=${preview(extra)}`)
  }
  if (missing.length > 0) {
    parts.push(`missing from incremental=${preview(missing)}`)
  }
  return `${path}: ${parts.join(', ')}`
}

export function formatOracleMismatch(
  check: string,
  context: string,
  diffs: readonly string[]
): string {
  return `[layout-cache-oracle] ${check} (${context}) differs from full recompute:\n${diffs.map((line) => `  - ${line}`).join('\n')}`
}
