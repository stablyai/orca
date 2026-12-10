// Parse and resolve `AGY_CLI_AUTO_COMPACT_OVERRIDE` values supported by `agy` 1.5.15+.

import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const AGY_CLI_AUTO_COMPACT_OVERRIDE_ENV = 'AGY_CLI_AUTO_COMPACT_OVERRIDE'
export const MAX_ANTIGRAVITY_AUTO_COMPACT_OVERRIDE_CHARS = 32

export type AntigravityAutoCompactOverrideSettings = {
  /** Optional `AGY_CLI_AUTO_COMPACT_OVERRIDE` value passed to `agy acp`; null leaves agy's default. */
  antigravityAutoCompactOverride?: string | null
}

export type AntigravityAutoCompactOverride =
  | { kind: 'tokens'; tokens: number }
  | { kind: 'percentage'; percentage: number }

const OVERRIDE_PATTERN = /^(\d+(?:\.\d+)?)([kKmM%])?$/

/** Parse an `AGY_CLI_AUTO_COMPACT_OVERRIDE` value (`500000`, `500K`, `0.5M`, `80%`); null when unset or invalid. */
export function parseAntigravityAutoCompactOverride(
  raw: unknown
): AntigravityAutoCompactOverride | null {
  if (typeof raw !== 'string') {
    return null
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_ANTIGRAVITY_AUTO_COMPACT_OVERRIDE_CHARS) {
    return null
  }
  const match = OVERRIDE_PATTERN.exec(trimmed)
  if (!match) {
    return null
  }
  const amount = Number(match[1])
  if (!Number.isFinite(amount) || amount <= 0) {
    return null
  }
  const suffix = match[2]?.toUpperCase()
  if (suffix === '%') {
    return amount <= 100 ? { kind: 'percentage', percentage: amount } : null
  }
  const multiplier = suffix === 'M' ? 1_000_000 : suffix === 'K' ? 1_000 : 1
  const tokens = Math.round(amount * multiplier)
  return Number.isSafeInteger(tokens) && tokens > 0 ? { kind: 'tokens', tokens } : null
}

/** Canonical spelling passed to `agy acp` (trimmed, uppercase `K`/`M` suffix); null when unset or invalid. */
export function normalizeAntigravityAutoCompactOverride(raw: unknown): string | null {
  if (typeof raw !== 'string' || parseAntigravityAutoCompactOverride(raw) === null) {
    return null
  }
  const trimmed = raw.trim()
  const last = trimmed.at(-1)
  return last === 'k' || last === 'm' ? `${trimmed.slice(0, -1)}${last.toUpperCase()}` : trimmed
}

/** Resolve an override against a model context window; undefined unless strictly below `windowTokens`. */
export function resolveAntigravityAutoCompactTokens(
  raw: unknown,
  windowTokens: number
): number | undefined {
  if (!Number.isFinite(windowTokens) || windowTokens <= 0) {
    return undefined
  }
  const parsed = parseAntigravityAutoCompactOverride(raw)
  if (!parsed) {
    return undefined
  }
  const tokens =
    parsed.kind === 'tokens' ? parsed.tokens : Math.round((windowTokens * parsed.percentage) / 100)
  return Number.isSafeInteger(tokens) && tokens > 0 && tokens < windowTokens ? tokens : undefined
}

/** Read `AGY_CLI_AUTO_COMPACT_OVERRIDE` from a launch environment (case-insensitive on Windows). */
export function readAntigravityAutoCompactOverrideEnv(
  env: Readonly<Record<string, string | undefined>> | undefined,
  platform: NodeJS.Platform = process.platform
): string | null {
  if (!env) {
    return null
  }
  const exact = env[AGY_CLI_AUTO_COMPACT_OVERRIDE_ENV]
  if (typeof exact === 'string') {
    const trimmed = exact.trim()
    return trimmed.length > 0 ? trimmed : null
  }
  if (platform !== 'win32') {
    return null
  }
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === AGY_CLI_AUTO_COMPACT_OVERRIDE_ENV && typeof value === 'string') {
      const trimmed = value.trim()
      return trimmed.length > 0 ? trimmed : null
    }
  }
  return null
}

/** Env overlay for `agy acp` when the host setting is configured; undefined leaves inherited env intact. */
export function antigravityAutoCompactOverrideEnv(
  settings: AntigravityAutoCompactOverrideSettings | null | undefined
): Record<string, string> | undefined {
  const normalized = normalizeAntigravityAutoCompactOverride(
    settings?.antigravityAutoCompactOverride
  )
  return normalized ? { [AGY_CLI_AUTO_COMPACT_OVERRIDE_ENV]: normalized } : undefined
}

/** Drop alternate-case `AGY_CLI_AUTO_COMPACT_OVERRIDE` aliases on Windows so they cannot shadow the uppercase entry. */
export function scrubAntigravityAutoCompactAliases(
  env: Record<string, string>,
  inherited: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (platform !== 'win32') {
    return []
  }
  const removed = [...new Set([...Object.keys(env), ...Object.keys(inherited)])].filter(
    (key) =>
      key.toUpperCase() === AGY_CLI_AUTO_COMPACT_OVERRIDE_ENV &&
      key !== AGY_CLI_AUTO_COMPACT_OVERRIDE_ENV
  )
  for (const key of removed) {
    delete env[key]
  }
  return removed
}

/** Return the `AGY_CLI_AUTO_COMPACT_OVERRIDE` overlay for Antigravity launches, recording scrubbed Windows aliases. */
export function prepareAntigravityLaunchAutoCompactEnv(
  agent: string,
  settings: AntigravityAutoCompactOverrideSettings | null | undefined,
  env: Record<string, string>,
  inherited: NodeJS.ProcessEnv,
  scrubbed: string[],
  platform: NodeJS.Platform = process.platform
): Record<string, string> | undefined {
  if (agent !== 'antigravity') {
    return undefined
  }
  const overlay = antigravityAutoCompactOverrideEnv(settings)
  if (overlay) {
    scrubbed.push(...scrubAntigravityAutoCompactAliases(env, inherited, platform))
  }
  return overlay
}

export const AntigravityAutoCompactOverrideSchema = lazyZodSchema(() =>
  z
    .string()
    .max(MAX_ANTIGRAVITY_AUTO_COMPACT_OVERRIDE_CHARS)
    .refine(
      (value) => parseAntigravityAutoCompactOverride(value) !== null,
      'Invalid Antigravity auto-compact override'
    )
    .nullable()
)
