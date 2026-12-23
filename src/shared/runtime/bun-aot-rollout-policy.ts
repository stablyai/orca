/** `darwin-pre-14.6` is Macs whose own SQLite could not read chats, so they ramp separately (#78037). */
export const BUN_AOT_ROLLOUT_PLATFORMS = ['darwin', 'darwin-pre-14.6', 'linux', 'win32'] as const

export type BunAotRolloutPlatform = (typeof BUN_AOT_ROLLOUT_PLATFORMS)[number]

export const BUN_AOT_POLICY_MAX_BYTES = 8 * 1024

/** Dormant until widened via `config/bun-aot-policy/v2/{next,stable}.json` or a subsequent release. */
export const BUN_AOT_RUNTIME_DEFAULT_ROLLOUT_PERCENT = 0

export type BunAotRolloutPolicy = {
  revision: number
  killSwitch?: boolean
  rolloutPercent?: number
  platforms?: Partial<Record<BunAotRolloutPlatform, number>>
}

export type BunAotRolloutEnrollment = 'opt_in' | 'rollout' | 'bundled'

export type BunAotRolloutDecision = {
  enabled: boolean
  enrollment: 'opt_in' | 'rollout' | 'off'
  enrolledByRollout: boolean
  killSwitched: boolean
}

function isRolloutPlatform(value: string): value is BunAotRolloutPlatform {
  return BUN_AOT_ROLLOUT_PLATFORMS.some((platform) => platform === value)
}

const ALLOWED_TOP_LEVEL_KEYS = new Set<string>([
  'revision',
  'killSwitch',
  'rolloutPercent',
  'platforms'
])

function isPercentInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseBunAotRolloutPolicy(
  text: string
): { ok: true; policy: BunAotRolloutPolicy } | { ok: false; error: string } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return {
      ok: false,
      error: `Invalid JSON: ${error instanceof Error ? error.message : 'parse error'}`
    }
  }
  if (!isPlainRecord(raw)) {
    return { ok: false, error: 'Policy must be a JSON object' }
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
      return { ok: false, error: `Unknown policy field: ${key}` }
    }
  }
  if (typeof raw.revision !== 'number' || !Number.isSafeInteger(raw.revision) || raw.revision < 0) {
    return { ok: false, error: 'revision must be a non-negative safe integer' }
  }
  if (raw.killSwitch !== undefined && typeof raw.killSwitch !== 'boolean') {
    return { ok: false, error: 'killSwitch must be a boolean' }
  }
  if (raw.rolloutPercent !== undefined && !isPercentInteger(raw.rolloutPercent)) {
    return { ok: false, error: 'rolloutPercent must be an integer between 0 and 100' }
  }
  let platforms: Partial<Record<BunAotRolloutPlatform, number>> | undefined
  if (raw.platforms !== undefined) {
    if (!isPlainRecord(raw.platforms)) {
      return { ok: false, error: 'platforms must be an object' }
    }
    platforms = {}
    for (const [key, value] of Object.entries(raw.platforms)) {
      if (!isRolloutPlatform(key)) {
        return { ok: false, error: `Unsupported platform key: ${key}` }
      }
      if (!isPercentInteger(value)) {
        return { ok: false, error: `platforms.${key} must be an integer between 0 and 100` }
      }
      platforms[key] = value
    }
  }
  return {
    ok: true,
    policy: {
      revision: raw.revision,
      ...(raw.killSwitch !== undefined ? { killSwitch: raw.killSwitch } : {}),
      ...(raw.rolloutPercent !== undefined ? { rolloutPercent: raw.rolloutPercent } : {}),
      ...(platforms !== undefined ? { platforms } : {})
    }
  }
}

export function resolveBunAotEffectiveRolloutPercent(
  policy: BunAotRolloutPolicy | null,
  platform: BunAotRolloutPlatform
): number {
  if (policy?.killSwitch === true) {
    return 0
  }
  return (
    policy?.platforms?.[platform] ??
    policy?.rolloutPercent ??
    BUN_AOT_RUNTIME_DEFAULT_ROLLOUT_PERCENT
  )
}

/**
 * Precedence:
 * 1. Remote `killSwitch` overrides all enrollment (including manual opt-in).
 * 2. Explicit user opt-out (`optOut === true`) always wins over staged rollout.
 * 3. Explicit user opt-in (`optIn === true`) stays enabled regardless of rollout percent.
 * 4. Otherwise, stable 0-99 install bucket determines staged rollout membership.
 */
export function evaluateBunAotRolloutDecision(options: {
  optIn: boolean
  optOut: boolean
  bucket: number | null
  platform: BunAotRolloutPlatform
  policy: BunAotRolloutPolicy | null
}): BunAotRolloutDecision {
  if (options.policy?.killSwitch === true) {
    return { enabled: false, enrollment: 'off', enrolledByRollout: false, killSwitched: true }
  }
  if (options.optOut) {
    return { enabled: false, enrollment: 'off', enrolledByRollout: false, killSwitched: false }
  }
  if (options.optIn) {
    return { enabled: true, enrollment: 'opt_in', enrolledByRollout: false, killSwitched: false }
  }
  const percent = resolveBunAotEffectiveRolloutPercent(options.policy, options.platform)
  const inRollout =
    percent >= 100 || (options.bucket !== null && options.bucket >= 0 && options.bucket < percent)
  return {
    enabled: inRollout,
    enrollment: inRollout ? 'rollout' : 'off',
    enrolledByRollout: inRollout,
    killSwitched: false
  }
}
