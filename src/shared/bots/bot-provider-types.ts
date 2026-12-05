import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { redactProviderSecrets } from './bot-provider-errors'
import type { BotAgent } from './bot-record-schemas'

export const BOT_PROVIDER_ADAPTERS = ['claude'] as const
export type BotProviderAdapter = (typeof BOT_PROVIDER_ADAPTERS)[number]

export const BOT_PROVIDER_PROTOCOLS = ['anthropic-messages'] as const
export type BotProviderProtocol = (typeof BOT_PROVIDER_PROTOCOLS)[number]

export const BOT_AUTH_MODES = [
  'host_default',
  'provider',
  'provider_binding_required',
  'provider_invalid'
] as const
export type BotAuthMode = (typeof BOT_AUTH_MODES)[number]

export const ANTHROPIC_DEFAULT_BASE_URL = 'https://api.anthropic.com'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

export type ProviderBaseUrlValidation =
  | { ok: true; normalizedUrl: string }
  | { ok: false; reason: string }

/** Remote endpoints require HTTPS; HTTP is restricted to explicit loopback addresses. */
export function validateProviderBaseUrl(rawUrl: string): ProviderBaseUrlValidation {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return { ok: false, reason: 'Base URL cannot be empty.' }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, reason: 'Base URL must be a valid URL.' }
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: 'Base URL must use https:// (or http:// for localhost).' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Base URL must not embed credentials.' }
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, reason: 'Base URL must not include query parameters or fragments.' }
  }
  const hostname = parsed.hostname.toLowerCase()
  if (parsed.protocol === 'http:' && !LOOPBACK_HOSTS.has(hostname)) {
    return {
      ok: false,
      reason: 'Remote provider endpoints must use HTTPS; HTTP is only allowed for localhost.'
    }
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')
  return { ok: true, normalizedUrl: `${parsed.origin}${normalizedPath}` }
}

/** Shared Anthropic Messages endpoint URL matching Anthropic SDK's `${ANTHROPIC_BASE_URL}/v1/messages`. */
export function buildProviderMessagesEndpoint(normalizedBaseUrl: string): string {
  return `${normalizedBaseUrl}/v1/messages`
}

export function normalizeProviderBaseUrl(rawUrl: string | undefined): string | undefined {
  if (rawUrl === undefined) {
    return undefined
  }
  const result = validateProviderBaseUrl(rawUrl)
  return result.ok ? result.normalizedUrl : undefined
}

export function providerNeedsReverification(
  provider: Pick<ProviderConfig, 'baseUrl' | 'verifiedBaseUrl'>
): boolean {
  const rawEffective = providerEffectiveBaseUrl(provider)
  const effectiveBaseUrl = normalizeProviderBaseUrl(rawEffective) ?? rawEffective
  if (effectiveBaseUrl === ANTHROPIC_DEFAULT_BASE_URL) {
    return false
  }
  return normalizeProviderBaseUrl(provider.verifiedBaseUrl) !== effectiveBaseUrl
}

const ProviderBaseUrlSchema = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .max(2048)
    .refine((value) => validateProviderBaseUrl(value).ok, 'Invalid provider Base URL')
    .transform((value) => normalizeProviderBaseUrl(value) ?? value)
)

const ProviderVerifiedBaseUrlSchema = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .transform((value) => normalizeProviderBaseUrl(value) ?? value)
)

const ProviderModelSchema = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(256)
    .refine((value) => !/[\r\n\0]/.test(value), 'Model name cannot contain control characters')
)

export const ProviderConfigSchema = lazyZodSchema(() =>
  z
    .object({
      id: z.string().min(1).max(128),
      displayName: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .refine(
          (value) => !/\p{Cc}/u.test(value),
          'Display name cannot contain control characters'
        ),
      adapter: z.enum(BOT_PROVIDER_ADAPTERS),
      protocol: z.enum(BOT_PROVIDER_PROTOCOLS),
      baseUrl: ProviderBaseUrlSchema.optional(),
      defaultModel: ProviderModelSchema.optional(),
      credentialRef: z.string().min(1).max(128),
      configVersion: z.number().int().positive().default(1),
      verifiedBaseUrl: ProviderVerifiedBaseUrlSchema.optional(),
      createdAt: z.number().int().nonnegative(),
      updatedAt: z.number().int().nonnegative()
    })
    .strict()
)
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>

export type CredentialProtectionState = 'os-keychain' | 'host-key' | 'none' | 'missing'

export type ProviderReferencedBot = {
  id: string
  name: string
}

/** Safe metadata returned to renderer/RPC clients; never includes secret values. */
export type ProviderConfigPublicView = ProviderConfig & {
  hasCredential: boolean
  credentialProtection: CredentialProtectionState
  needsReverification: boolean
  referencedByBots?: readonly ProviderReferencedBot[]
}

export const BotExecutionConfigSchema = lazyZodSchema(() =>
  z.discriminatedUnion('authMode', [
    z
      .object({
        authMode: z.literal('host_default')
      })
      .strict(),
    z
      .object({
        authMode: z.literal('provider'),
        providerId: z.string().min(1).max(128),
        modelOverride: ProviderModelSchema.optional()
      })
      .strict(),
    z
      .object({
        authMode: z.literal('provider_binding_required'),
        modelOverride: ProviderModelSchema.optional()
      })
      .strict()
  ])
)
const SENSITIVE_EXECUTION_KEY_PATTERN = /api[-_]?key|secret|token|password|authorization/i
const MAX_RAW_EXECUTION_DEPTH = 4
const MAX_RAW_EXECUTION_STRING_LENGTH = 500

function sanitizeRawExecution(input: unknown, depth = 0): unknown {
  if (input === null || input === undefined) {
    return input
  }
  if (typeof input === 'string') {
    return redactProviderSecrets(input, [], { redactPatternsWithoutSecrets: true }).slice(
      0,
      MAX_RAW_EXECUTION_STRING_LENGTH
    )
  }
  if (typeof input === 'number' || typeof input === 'boolean') {
    return input
  }
  if (depth >= MAX_RAW_EXECUTION_DEPTH) {
    return '[REDACTED:max-depth]'
  }
  if (Array.isArray(input)) {
    return input.slice(0, 32).map((item) => sanitizeRawExecution(item, depth + 1))
  }
  if (typeof input === 'object') {
    if (
      depth === 0 &&
      'authMode' in input &&
      Object.getOwnPropertyDescriptor(input, 'authMode')?.value === 'provider_invalid' &&
      'rawExecution' in input
    ) {
      return sanitizeRawExecution(
        Object.getOwnPropertyDescriptor(input, 'rawExecution')?.value,
        depth + 1
      )
    }
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(input)) {
      if (SENSITIVE_EXECUTION_KEY_PATTERN.test(key)) {
        continue
      }
      out[key] = sanitizeRawExecution(value, depth + 1)
    }
    return out
  }
  return undefined
}

const BotExecutionInvalidSchema = lazyZodSchema(() =>
  z
    .object({
      authMode: z.literal('provider_invalid'),
      reason: z.string().min(1).max(500).optional(),
      rawExecution: z.unknown().optional()
    })
    .strict()
)

const PersistedBotExecutionUnionSchema = lazyZodSchema(() =>
  z.union([BotExecutionConfigSchema, BotExecutionInvalidSchema])
)

/** Persisted bot execution schema: keeps malformed records intact as provider_invalid instead of dropping the bot or falling back to host_default. */
export const PersistedBotExecutionConfigSchema = lazyZodSchema(() =>
  PersistedBotExecutionUnionSchema.optional().catch((context) => {
    const firstIssue = context.issues[0]?.message ?? 'Malformed provider execution configuration'
    const rawExecution = sanitizeRawExecution(context.input)
    return {
      authMode: 'provider_invalid' as const,
      reason: firstIssue.slice(0, 500),
      ...(rawExecution !== undefined ? { rawExecution } : {})
    }
  })
)

export type BotExecutionConfig = z.infer<typeof PersistedBotExecutionUnionSchema>

/** Immutable per-run snapshot of resolved Bot execution provenance. */
export type BotExecutionContext = Readonly<{
  botId: string
  runId: string
  executionHostId: string
  authMode: BotAuthMode
  resolvedProviderId: string | null
  adapter: BotProviderAdapter | null
  protocol: BotProviderProtocol | null
  baseUrl: string | null
  effectiveModel: string | null
  configVersion: number | null
  credentialRef: string | null
}>

export function normalizeBotExecutionConfig(
  execution: BotExecutionConfig | undefined | null
): BotExecutionConfig {
  if (execution === undefined || execution === null) {
    return { authMode: 'host_default' }
  }
  if (execution.authMode === 'host_default') {
    return { authMode: 'host_default' }
  }
  if (execution.authMode === 'provider_binding_required') {
    return {
      authMode: 'provider_binding_required',
      ...(execution.modelOverride ? { modelOverride: execution.modelOverride } : {})
    }
  }
  if (execution.authMode === 'provider_invalid') {
    return {
      authMode: 'provider_invalid',
      ...(execution.reason ? { reason: execution.reason } : {}),
      ...(execution.rawExecution !== undefined ? { rawExecution: execution.rawExecution } : {})
    }
  }
  if (execution.authMode === 'provider') {
    return {
      authMode: 'provider',
      providerId: execution.providerId,
      ...(execution.modelOverride ? { modelOverride: execution.modelOverride } : {})
    }
  }
  const unknownMode =
    typeof execution === 'object' && 'authMode' in execution
      ? Object.getOwnPropertyDescriptor(execution, 'authMode')?.value
      : execution
  throw new Error(`Invalid bot execution authMode: ${String(unknownMode)}`)
}

const ADAPTER_PROTOCOLS: Record<BotProviderAdapter, readonly BotProviderProtocol[]> = {
  claude: ['anthropic-messages']
}

export function isAdapterProtocolCompatible(
  adapter: BotProviderAdapter,
  protocol: BotProviderProtocol
): boolean {
  return ADAPTER_PROTOCOLS[adapter].includes(protocol)
}

export function isBotAgentCompatibleWithProvider(
  agent: BotAgent,
  adapter: BotProviderAdapter
): boolean {
  return agent === adapter
}

export function botRequiresProviderBinding(
  execution: BotExecutionConfig | undefined | null
): boolean {
  return (
    execution?.authMode === 'provider' ||
    execution?.authMode === 'provider_binding_required' ||
    execution?.authMode === 'provider_invalid'
  )
}

export function providerEffectiveBaseUrl(provider: Pick<ProviderConfig, 'baseUrl'>): string {
  return provider.baseUrl ?? ANTHROPIC_DEFAULT_BASE_URL
}
