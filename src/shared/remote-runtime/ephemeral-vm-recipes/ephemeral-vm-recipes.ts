import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { parsePairingCode } from '../pairing/pairing'
import {
  MAX_SSH_RELAY_GRACE_PERIOD_SECONDS,
  MIN_SSH_RELAY_GRACE_PERIOD_SECONDS
} from '../ssh/ssh-types'
import { assertJsonTextStructureWithinLimits } from '../../json-stream/json-text-structure-limit'
import { isGitAccess, type GitAccess } from '../../workspace-setup/environment-doctor/git-access'
import { ephemeralVmFailure, type EphemeralVmFailure } from './ephemeral-vm-failure-copy'

const JsonValueSchema: z.ZodType<JsonValue> = lazyZodSchema(() =>
  z.lazy(() =>
    z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.null(),
      z.array(JsonValueSchema),
      z.record(z.string(), JsonValueSchema)
    ])
  )
)

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue }

export const EPHEMERAL_VM_RECIPE_JSON_STRUCTURE_LIMITS = {
  structuralTokens: 256 * 1024,
  nestingDepth: 64
} as const

const SavedPortForwardSchema = lazyZodSchema(() =>
  z
    .object({
      localPort: z.number().int().min(1).max(65535),
      remoteHost: z.string().min(1),
      remotePort: z.number().int().min(1).max(65535),
      label: z.string().min(1).optional()
    })
    .strict()
)

export const EphemeralVmRecipeSshTargetSchema = lazyZodSchema(() =>
  z
    .object({
      label: z.string().min(1),
      configHost: z.string().min(1).optional(),
      host: z.string().min(1),
      port: z.number().int().min(1).max(65535),
      username: z.string(),
      identityFile: z.string().min(1).optional(),
      identityAgent: z.string().min(1).optional(),
      identitiesOnly: z.boolean().optional(),
      proxyCommand: z.string().min(1).optional(),
      jumpHost: z.string().min(1).optional(),
      relayGracePeriodSeconds: z
        .number()
        .int()
        .refine(
          (value) =>
            value === 0 ||
            (value >= MIN_SSH_RELAY_GRACE_PERIOD_SECONDS &&
              value <= MAX_SSH_RELAY_GRACE_PERIOD_SECONDS),
          `Relay grace period must be 0 or between ${MIN_SSH_RELAY_GRACE_PERIOD_SECONDS} and ${MAX_SSH_RELAY_GRACE_PERIOD_SECONDS} seconds.`
        )
        .optional(),
      portForwards: z.array(SavedPortForwardSchema).optional()
    })
    .strict()
)

const EphemeralVmRecipeOrcaServerConnectionSchema = lazyZodSchema(() =>
  z
    .object({
      type: z.literal('orca-server'),
      pairingCode: z.string().min(1),
      projectRoot: z.string().min(1)
    })
    .strict()
)

const EphemeralVmRecipeSshConnectionSchema = lazyZodSchema(() =>
  z
    .object({
      type: z.literal('ssh'),
      target: EphemeralVmRecipeSshTargetSchema,
      projectRoot: z.string().min(1)
    })
    .strict()
)

export const EphemeralVmRecipeConnectionSchema = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    EphemeralVmRecipeOrcaServerConnectionSchema,
    EphemeralVmRecipeSshConnectionSchema
  ])
)

export type EphemeralVmRecipeConnection = z.infer<typeof EphemeralVmRecipeConnectionSchema>

export const EphemeralVmRecipeLegacyResultSchema = lazyZodSchema(() =>
  z
    .object({
      schemaVersion: z.literal(1),
      pairingCode: z.string().min(1),
      projectRoot: z.string().min(1),
      userData: z.record(z.string(), JsonValueSchema).optional()
    })
    .strict()
)

export const EphemeralVmRecipeConnectionResultSchema = lazyZodSchema(() =>
  z
    .object({
      schemaVersion: z.literal(1),
      connection: EphemeralVmRecipeConnectionSchema,
      userData: z.record(z.string(), JsonValueSchema).optional()
    })
    .strict()
)

export const EphemeralVmRecipeProvisionedRootLegacyResultSchema = lazyZodSchema(() =>
  z
    .object({
      schemaVersion: z.literal(2),
      checkoutMode: z.literal('provisioned-root'),
      pairingCode: z.string().min(1),
      projectRoot: z.string().min(1),
      userData: z.record(z.string(), JsonValueSchema).optional()
    })
    .strict()
)

export const EphemeralVmRecipeProvisionedRootConnectionResultSchema = lazyZodSchema(() =>
  z
    .object({
      schemaVersion: z.literal(2),
      checkoutMode: z.literal('provisioned-root'),
      connection: EphemeralVmRecipeConnectionSchema,
      userData: z.record(z.string(), JsonValueSchema).optional()
    })
    .strict()
)

export const EphemeralVmRecipeResultSchema = lazyZodSchema(() =>
  z.union([
    EphemeralVmRecipeLegacyResultSchema,
    EphemeralVmRecipeConnectionResultSchema,
    EphemeralVmRecipeProvisionedRootLegacyResultSchema,
    EphemeralVmRecipeProvisionedRootConnectionResultSchema
  ])
)

export type EphemeralVmRecipeResult = z.infer<typeof EphemeralVmRecipeResultSchema>

export type EphemeralVmRecipeResultParseResult =
  | { ok: true; result: EphemeralVmRecipeResult; gitAccess?: GitAccess }
  | ({ ok: false } & EphemeralVmFailure)

export type EphemeralVmRecipeDoctorCheckStatus = 'pass' | 'warn' | 'fail'

export type EphemeralVmRecipeDoctorCheck = {
  id: string
  status: EphemeralVmRecipeDoctorCheckStatus
  message: string
  remediation?: string
}

export type EphemeralVmRecipeDoctorResult = {
  recipeId: string
  repoPath: string
  ok: boolean
  checks: EphemeralVmRecipeDoctorCheck[]
}

export function parseEphemeralVmRecipeResult(stdout: string): EphemeralVmRecipeResultParseResult {
  const trimmed = stdout.trim()
  if (!trimmed) {
    return { ok: false, ...ephemeralVmFailure('recipeResultMissing') }
  }
  let parsed: unknown
  try {
    assertJsonTextStructureWithinLimits(trimmed, EPHEMERAL_VM_RECIPE_JSON_STRUCTURE_LIMITS)
    parsed = JSON.parse(trimmed)
  } catch {
    return { ok: false, ...ephemeralVmFailure('recipeResultNotJsonObject') }
  }
  let gitAccess: GitAccess | undefined
  // Create-time check metadata is transient so older builds can still read the saved recipe result.
  if (parsed && typeof parsed === 'object' && 'gitAccess' in parsed) {
    const { gitAccess: declaredAccess, ...connectionResult } = parsed
    if (!isGitAccess(declaredAccess)) {
      return { ok: false, error: 'Recipe result gitAccess must be "write", "read", or "none".' }
    }
    gitAccess = declaredAccess
    parsed = connectionResult
  }
  const result = EphemeralVmRecipeResultSchema.safeParse(parsed)
  if (!result.success) {
    return { ok: false, error: result.error.issues[0]?.message ?? 'Invalid recipe result.' }
  }
  const connection = getEphemeralVmRecipeResultConnection(result.data)
  if (connection.type === 'orca-server' && !parsePairingCode(connection.pairingCode)) {
    return { ok: false, ...ephemeralVmFailure('recipeResultPairingCodeInvalid') }
  }
  if (!isAbsoluteRuntimePath(connection.projectRoot)) {
    return { ok: false, ...ephemeralVmFailure('recipeResultProjectRootNotAbsolute') }
  }
  return { ok: true, result: result.data, ...(gitAccess ? { gitAccess } : {}) }
}

export function getEphemeralVmRecipeResultConnection(
  result: EphemeralVmRecipeResult
): EphemeralVmRecipeConnection {
  if ('connection' in result) {
    return result.connection
  }
  return {
    type: 'orca-server',
    pairingCode: result.pairingCode,
    projectRoot: result.projectRoot
  }
}

export function getEphemeralVmRecipeResultProjectRoot(result: EphemeralVmRecipeResult): string {
  return getEphemeralVmRecipeResultConnection(result).projectRoot
}

export function getEphemeralVmRecipeResultCheckoutMode(
  result: EphemeralVmRecipeResult
): 'orca-worktree' | 'provisioned-root' {
  return result.schemaVersion === 2 ? 'provisioned-root' : 'orca-worktree'
}

export function getEphemeralVmRecipeResultPairingCode(
  result: EphemeralVmRecipeResult
): string | null {
  const connection = getEphemeralVmRecipeResultConnection(result)
  return connection.type === 'orca-server' ? connection.pairingCode : null
}

export function isAbsoluteRuntimePath(path: string): boolean {
  return (
    path.startsWith('/') ||
    /^[A-Za-z]:[\\/]/.test(path) ||
    path.startsWith('\\\\') ||
    path.startsWith('//')
  )
}
