import type { ProviderRateLimits } from './rate-limit-types'

export type ExternalUsageProvider = 'claude' | 'codex' | 'antigravity'

export type UsageSourceMode = 'native' | 'external'

export type ExternalUsageOutputFormat = 'orca-v1' | 'ai-usagebar'

export type ExternalUsageCommandConfig = {
  command: string
  args?: string[]
  format?: ExternalUsageOutputFormat
  accountSelector?: string
  cacheTtlSeconds?: number
  fallbackToNative?: boolean
}

export type AccountUsageSourceOverride = {
  mode: UsageSourceMode
  external?: ExternalUsageCommandConfig
}

export type ProviderUsageSourceSetting = {
  mode: UsageSourceMode
  external?: ExternalUsageCommandConfig
  accounts?: Record<string, AccountUsageSourceOverride>
}

export type ExternalUsageSourcesSettings = Partial<
  Record<ExternalUsageProvider, ProviderUsageSourceSetting>
>

export type EffectiveUsageSource =
  | { mode: 'native' }
  | { mode: 'external'; external: ExternalUsageCommandConfig }

export type ExternalUsageAccountLookupHint = {
  accountId: string | null
  displayName?: string | null
  email?: string | null
  organizationName?: string | null
  runtime?: 'host' | 'wsl'
  wslDistro?: string | null
}

export type ExternalUsageAccountPreview = {
  id: string
  label: string
  status: string
  sessionPercent: number | null
  weeklyPercent: number | null
}

export type ExternalUsageTestResult = {
  ok: boolean
  error: string | null
  durationMs: number
  entryCount: number
  matchedReading: ProviderRateLimits | null
  accountsPreview: ExternalUsageAccountPreview[]
}

export const SYSTEM_DEFAULT_USAGE_ACCOUNT_KEY = 'system-default'
const EXTERNAL_ANTIGRAVITY_ACCOUNT_ID_PREFIX = 'external:'

/** Antigravity rows only an external command reports carry this prefix; they have no native account. */
export function toExternalAntigravityAccountId(externalEntryId: string): string {
  return `${EXTERNAL_ANTIGRAVITY_ACCOUNT_ID_PREFIX}${externalEntryId}`
}

export function isExternalAntigravityAccountId(accountId: string): boolean {
  return accountId.startsWith(EXTERNAL_ANTIGRAVITY_ACCOUNT_ID_PREFIX)
}
export const EXTERNAL_USAGE_PROVIDERS: readonly ExternalUsageProvider[] = [
  'claude',
  'codex',
  'antigravity'
]
const MAX_ARGS = 32
const MIN_CACHE_TTL_SECONDS = 10
const MAX_CACHE_TTL_SECONDS = 600
export const DEFAULT_EXTERNAL_USAGE_CACHE_TTL_SECONDS = 45

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeFormat(raw: unknown): ExternalUsageOutputFormat {
  return raw === 'ai-usagebar' ? 'ai-usagebar' : 'orca-v1'
}

/** Clamps a cache TTL into the supported range; undefined when it is not a finite number. */
export function normalizeExternalUsageCacheTtl(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return undefined
  }
  return Math.min(MAX_CACHE_TTL_SECONDS, Math.max(MIN_CACHE_TTL_SECONDS, Math.round(raw)))
}

function normalizeCommandConfig(
  raw: unknown,
  allowEmptyCommand: boolean
): ExternalUsageCommandConfig | undefined {
  if (!isRecord(raw)) {
    return undefined
  }
  const command = typeof raw.command === 'string' ? raw.command.trim() : ''
  if (!command && !allowEmptyCommand) {
    return undefined
  }
  // Why untrimmed: each entry is one argv value, so empty and padded values are meaningful.
  const args = Array.isArray(raw.args)
    ? raw.args.filter((item): item is string => typeof item === 'string').slice(0, MAX_ARGS)
    : undefined
  const accountSelector =
    typeof raw.accountSelector === 'string' && raw.accountSelector.trim().length > 0
      ? raw.accountSelector.trim()
      : undefined
  const cacheTtlSeconds = normalizeExternalUsageCacheTtl(raw.cacheTtlSeconds)
  const fallbackToNative =
    typeof raw.fallbackToNative === 'boolean' ? raw.fallbackToNative : undefined
  return {
    command,
    ...(args !== undefined ? { args } : {}),
    ...(raw.format !== undefined ? { format: normalizeFormat(raw.format) } : {}),
    ...(accountSelector ? { accountSelector } : {}),
    ...(cacheTtlSeconds !== undefined ? { cacheTtlSeconds } : {}),
    ...(fallbackToNative !== undefined ? { fallbackToNative } : {})
  }
}

export function normalizeExternalUsageSources(raw: unknown): ExternalUsageSourcesSettings {
  if (!isRecord(raw)) {
    return {}
  }
  const result: ExternalUsageSourcesSettings = {}
  for (const provider of EXTERNAL_USAGE_PROVIDERS) {
    const entry = raw[provider]
    if (!isRecord(entry)) {
      continue
    }
    const mode: UsageSourceMode = entry.mode === 'external' ? 'external' : 'native'
    const external = normalizeCommandConfig(entry.external, false)
    const normalizedAccounts: Record<string, AccountUsageSourceOverride> = {}
    if (isRecord(entry.accounts)) {
      for (const [accountId, override] of Object.entries(entry.accounts)) {
        const key = accountId.trim()
        if (!key || !isRecord(override)) {
          continue
        }
        const overrideMode: UsageSourceMode = override.mode === 'external' ? 'external' : 'native'
        const overrideExternal = normalizeCommandConfig(override.external, true)
        if (overrideMode === 'external' && !overrideExternal?.command && !external?.command) {
          continue
        }
        normalizedAccounts[key] = {
          mode: overrideMode,
          ...(overrideExternal ? { external: overrideExternal } : {})
        }
      }
    }
    if (
      (mode === 'external' && external) ||
      external ||
      Object.keys(normalizedAccounts).length > 0
    ) {
      result[provider] = {
        mode: mode === 'external' && external ? 'external' : 'native',
        ...(external ? { external } : {}),
        ...(Object.keys(normalizedAccounts).length > 0 ? { accounts: normalizedAccounts } : {})
      }
    }
  }
  return result
}

export function resolveEffectiveUsageSource(
  settings: ExternalUsageSourcesSettings | undefined,
  provider: ExternalUsageProvider,
  accountId: string | null
): EffectiveUsageSource {
  const providerSetting = settings?.[provider]
  if (!providerSetting) {
    return { mode: 'native' }
  }
  const key = accountId ?? SYSTEM_DEFAULT_USAGE_ACCOUNT_KEY
  const override = providerSetting.accounts?.[key]
  if (override) {
    if (override.mode === 'native') {
      return { mode: 'native' }
    }
    const base = providerSetting.external
    const mergedCommand = override.external?.command?.trim() || base?.command?.trim() || ''
    if (!mergedCommand) {
      return { mode: 'native' }
    }
    return {
      mode: 'external',
      external: {
        command: mergedCommand,
        args: override.external?.args ?? base?.args,
        format: override.external?.format ?? base?.format ?? 'orca-v1',
        accountSelector: override.external?.accountSelector ?? base?.accountSelector,
        cacheTtlSeconds: override.external?.cacheTtlSeconds ?? base?.cacheTtlSeconds,
        fallbackToNative: override.external?.fallbackToNative ?? base?.fallbackToNative
      }
    }
  }
  if (providerSetting.mode === 'external' && providerSetting.external?.command?.trim()) {
    return {
      mode: 'external',
      external: {
        ...providerSetting.external,
        format: providerSetting.external.format ?? 'orca-v1'
      }
    }
  }
  return { mode: 'native' }
}

export function hasAnyExternalUsageSource(
  settings: ExternalUsageSourcesSettings | undefined,
  provider: ExternalUsageProvider
): boolean {
  const providerSetting = settings?.[provider]
  if (!providerSetting) {
    return false
  }
  if (providerSetting.mode === 'external' && providerSetting.external?.command?.trim()) {
    return true
  }
  return Object.values(providerSetting.accounts ?? {}).some(
    (override) =>
      override.mode === 'external' &&
      Boolean(override.external?.command?.trim() || providerSetting.external?.command?.trim())
  )
}
