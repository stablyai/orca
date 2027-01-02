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

/** Helpers that ramp apart from the shared platform percentages; one without an entry is at 0. */
export const BUN_AOT_STAGED_HELPERS = [
  'macos-daemon',
  'macos-computer-sidecar',
  'terminal-daemon',
  'linux-daemon-v4',
  // AppImages, which ramp apart from deb and rpm, and by chip.
  'linux-daemon-appimage-v4',
  'linux-daemon-appimage-arm64-v4',
  // Read by 1.4.325 only, on both chips; it lacks a ready Node copy to fall back to.
  'macos-daemon-v4',
  'macos-daemon-v5',
  'macos-daemon-v5-x64',
  'windows-daemon-v4',
  // The server on SSH and WSL Linux hosts, whatever the desktop's own platform. Never use the names without v2;
  // docs/telemetry/bun-aot-rollout-dashboard.md says why, and what to check before raising these.
  'linux-server-v2',
  // The same server on arm64 hosts, which ramp apart.
  'linux-server-arm64-v2',
  // That server's terminals, once it runs on Bun itself.
  'linux-server-daemon',
  // Not a Bun helper: xterm's faster parser for terminals that Node runs.
  'node-terminal-fast-path'
] as const

export type BunAotStagedHelper = (typeof BUN_AOT_STAGED_HELPERS)[number]

/** Without a policy entry these are off even for people who opted in. */
export const BUN_AOT_HELPERS_OFF_WITHOUT_POLICY: ReadonlySet<BunAotStagedHelper> = new Set([
  'macos-daemon',
  'terminal-daemon',
  'linux-daemon-v4',
  'linux-daemon-appimage-v4',
  'linux-daemon-appimage-arm64-v4',
  'macos-daemon-v4',
  'macos-daemon-v5',
  'macos-daemon-v5-x64',
  'windows-daemon-v4',
  'linux-server-v2',
  'linux-server-arm64-v2',
  'linux-server-daemon',
  'node-terminal-fast-path'
])

export type BunAotStagedHelperPolicy = {
  revision: number
  helpers: Partial<
    Record<BunAotStagedHelper, Pick<BunAotRolloutPolicy, 'killSwitch' | 'rolloutPercent'>>
  >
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

// Its own copy: a release script loads this file and Node cannot resolve an extensionless import.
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

/** Skips names it does not know, so a later helper or field cannot freeze released apps; CI rejects them. */
export function parseBunAotStagedHelperPolicy(
  text: string
): { ok: true; policy: BunAotStagedHelperPolicy } | { ok: false; error: string } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, error: 'Invalid JSON' }
  }
  if (!isPlainRecord(raw) || !isPlainRecord(raw.helpers)) {
    return { ok: false, error: 'Policy must be a JSON object with a helpers object' }
  }
  if (typeof raw.revision !== 'number' || !Number.isSafeInteger(raw.revision) || raw.revision < 0) {
    return { ok: false, error: 'revision must be a non-negative safe integer' }
  }
  const helpers: BunAotStagedHelperPolicy['helpers'] = {}
  for (const helper of BUN_AOT_STAGED_HELPERS) {
    const entry = raw.helpers[helper]
    if (entry === undefined) {
      continue
    }
    if (!isPlainRecord(entry)) {
      return { ok: false, error: `helpers.${helper} must be an object` }
    }
    const { killSwitch, rolloutPercent } = entry
    if (killSwitch !== undefined && typeof killSwitch !== 'boolean') {
      return { ok: false, error: `helpers.${helper}.killSwitch must be a boolean` }
    }
    if (rolloutPercent !== undefined && !isPercentInteger(rolloutPercent)) {
      return { ok: false, error: `helpers.${helper}.rolloutPercent must be between 0 and 100` }
    }
    helpers[helper] = {
      ...(killSwitch !== undefined ? { killSwitch } : {}),
      ...(rolloutPercent !== undefined ? { rolloutPercent } : {})
    }
  }
  return { ok: true, policy: { revision: raw.revision, helpers } }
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
  return decideBunAotRollout({
    ...options,
    killSwitch: options.policy?.killSwitch === true,
    percent: resolveBunAotEffectiveRolloutPercent(options.policy, options.platform)
  })
}

/** The same precedence for one staged helper; the shared decision must also allow it. */
export function evaluateBunAotStagedHelper(options: {
  helper: BunAotStagedHelper
  optIn: boolean
  optOut: boolean
  bucket: number | null
  policy: BunAotStagedHelperPolicy | null
}): BunAotRolloutDecision {
  const entry = options.policy?.helpers[options.helper]
  return decideBunAotRollout({
    ...options,
    killSwitch: entry
      ? entry.killSwitch === true
      : BUN_AOT_HELPERS_OFF_WITHOUT_POLICY.has(options.helper),
    percent: entry?.rolloutPercent ?? 0
  })
}

function decideBunAotRollout(options: {
  optIn: boolean
  optOut: boolean
  bucket: number | null
  killSwitch: boolean
  percent: number
}): BunAotRolloutDecision {
  if (options.killSwitch) {
    return { enabled: false, enrollment: 'off', enrolledByRollout: false, killSwitched: true }
  }
  if (options.optOut) {
    return { enabled: false, enrollment: 'off', enrolledByRollout: false, killSwitched: false }
  }
  if (options.optIn) {
    return { enabled: true, enrollment: 'opt_in', enrolledByRollout: false, killSwitched: false }
  }
  const { bucket, percent } = options
  const inRollout = percent >= 100 || (bucket !== null && bucket >= 0 && bucket < percent)
  return {
    enabled: inRollout,
    enrollment: inRollout ? 'rollout' : 'off',
    enrolledByRollout: inRollout,
    killSwitched: false
  }
}
