// Build scripts load this file as raw .ts under Node, so it imports nothing but zod.
import { z } from 'zod'

export const ORCAD_PROFILE_PREFLIGHT_FLAG = '--orcad-profile-state-preflight'
export const ORCAD_STARTUP_PREFLIGHT_FLAG = '--orcad-startup-preflight'
/** Desktops repair a host's server on these texts: a file is missing, or its content changed. */
export const ORCAD_ARTIFACTS_ALTERED_MESSAGE =
  'The bundled Orca artifacts are incomplete or altered'
export const ORCAD_ARTIFACT_IDENTITY_MESSAGE =
  'The bundled runtime returned invalid readiness identity'
/** Thrown by the asking side when the answer names another build than the one installed. */
export const ORCAD_PREFLIGHT_MISMATCH_MESSAGE =
  'Profile preflight did not run under the expected candidate runtime'
/** Asks a profile preflight to record the slot's startup qualification; a build that predates it ignores the variable. */
export const ORCAD_RECORD_STARTUP_QUALIFICATION_ENV = 'ORCAD_RECORD_STARTUP_QUALIFICATION'
export const ORCAD_PROFILE_PREFLIGHT_TIMEOUT_MS = 90_000
// Server startup follows the disposable native/SQLite probe on every bundled launch.
export const ORCAD_STARTUP_READINESS_TIMEOUT_MS = ORCAD_PROFILE_PREFLIGHT_TIMEOUT_MS + 90_000

export const ORCAD_PREFLIGHT_RUNTIMES = ['node', 'bun'] as const

/** The runtime the caller launched; the candidate must prove it ran under exactly this one. */
export type OrcadPreflightRuntimeIdentity = {
  runtime: (typeof ORCAD_PREFLIGHT_RUNTIMES)[number]
  runtimeVersion: string
}

// Self-contained lazy proxy for this plain z.object so raw Node build scripts keep importing only zod.
function lazySchema<T extends z.ZodType>(factory: () => T): T {
  let materialized: T | undefined
  const resolve = (): T => (materialized ??= factory())
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy forwards every ZodType property and method to the materialized T instance.
  return new Proxy({} as T, {
    get(_target, prop) {
      const schema = resolve()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Dynamic Proxy forwarding reads any PropertyKey on the materialized ZodType instance.
      const value: unknown = (schema as Record<PropertyKey, unknown>)[prop]
      return typeof value === 'function' ? value.bind(schema) : value
    },
    has(_target, prop) {
      return Reflect.has(resolve(), prop)
    },
    ownKeys() {
      return Reflect.ownKeys(resolve())
    },
    getOwnPropertyDescriptor(_target, prop) {
      const descriptor = Reflect.getOwnPropertyDescriptor(resolve(), prop)
      return descriptor ? { ...descriptor, configurable: true } : undefined
    },
    getPrototypeOf() {
      return Reflect.getPrototypeOf(resolve())
    }
  })
}

export const orcadProfilePreflightResponseSchema = lazySchema(() =>
  z.object({
    type: z.literal('orca_profile_state_ready'),
    nonce: z.string().uuid(),
    runtime: z.enum(ORCAD_PREFLIGHT_RUNTIMES),
    runtimeVersion: z.string().min(1),
    artifactVersion: z.string().regex(/^\d+\.\d+\.\d+\+[a-f0-9]{12}$/),
    sqliteVersion: z.string().min(1),
    revision: z.number().int().positive(),
    /** Daemon generations alive under the served data root, when asked; null when unverifiable. */
    liveDaemonProtocols: z.array(z.number().int().positive()).nullable().optional(),
    /** Candidate daemon protocol facts so older updaters can check live daemon compatibility. */
    daemonProtocol: z
      .object({
        protocolVersion: z.number().int().positive(),
        previousProtocolVersions: z.array(z.number().int().positive())
      })
      .optional(),
    /** Declared from the build's own code: it waits for its supervisor's commit and takes no agent work before it. */
    candidateCommit: z
      .object({ supervisorIpc: z.string().min(1), heldIngress: z.boolean() })
      .optional(),
    /** This run recorded the slot's startup qualification for its next launch. */
    startupQualified: z.boolean().optional()
  })
)

export type OrcadProfilePreflightResponse = z.infer<typeof orcadProfilePreflightResponseSchema>

/** A fresh challenge prevents stale or unrelated output from admitting a candidate. */
export function parseOrcadProfilePreflight(
  output: string,
  nonce: string,
  expected: OrcadPreflightRuntimeIdentity | readonly OrcadPreflightRuntimeIdentity[],
  artifactVersion?: string
): OrcadProfilePreflightResponse {
  const response = orcadProfilePreflightResponseSchema.parse(JSON.parse(output.trim()))
  const expectedList = Array.isArray(expected) ? expected : [expected]
  const runtimeMatches = expectedList.some(
    (candidate) =>
      response.runtime === candidate.runtime &&
      (candidate.runtimeVersion === '*' || response.runtimeVersion === candidate.runtimeVersion)
  )
  if (
    response.nonce !== nonce ||
    !runtimeMatches ||
    (artifactVersion !== undefined && response.artifactVersion !== artifactVersion)
  ) {
    throw new Error(ORCAD_PREFLIGHT_MISMATCH_MESSAGE)
  }
  return response
}
