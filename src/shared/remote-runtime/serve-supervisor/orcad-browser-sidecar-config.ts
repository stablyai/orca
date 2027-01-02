export type OrcadBrowserSidecarMode = 'on-demand' | 'eager' | 'off'

export const ORCA_BROWSER_SIDECAR_ENV = 'ORCA_BROWSER_SIDECAR'
export const ORCA_BROWSER_IDLE_TIMEOUT_ENV = 'ORCA_BROWSER_IDLE_TIMEOUT_MS'
export const DEFAULT_ORCAD_BROWSER_SIDECAR_MODE: OrcadBrowserSidecarMode = 'on-demand'
export const DEFAULT_ORCAD_BROWSER_IDLE_TIMEOUT_MS = 5 * 60_000
export const MIN_ORCAD_BROWSER_IDLE_TIMEOUT_MS = 1_000
export const MAX_ORCAD_BROWSER_IDLE_TIMEOUT_MS = 24 * 60 * 60_000

const VALID_MODES = new Set<string>(['on-demand', 'eager', 'off'])

function isOrcadBrowserSidecarMode(value: string): value is OrcadBrowserSidecarMode {
  return VALID_MODES.has(value)
}

export function parseOrcadBrowserSidecarMode(
  raw: string,
  sourceLabel: string
): OrcadBrowserSidecarMode {
  const trimmed = raw.trim()
  if (isOrcadBrowserSidecarMode(trimmed)) {
    return trimmed
  }
  throw new Error(`Invalid ${sourceLabel} value "${raw}". Expected one of: on-demand, eager, off.`)
}

export function resolveOrcadBrowserSidecarMode(input: {
  flagMode?: string | null
  noBrowser?: boolean
  env?: NodeJS.ProcessEnv
}): OrcadBrowserSidecarMode {
  const hasFlagMode = input.flagMode !== undefined && input.flagMode !== null
  if (input.noBrowser && hasFlagMode) {
    throw new Error('Use either --no-browser or --browser-sidecar, not both.')
  }
  if (input.noBrowser) {
    return 'off'
  }
  if (hasFlagMode) {
    return parseOrcadBrowserSidecarMode(input.flagMode!, '--browser-sidecar')
  }
  const rawEnv = (input.env ?? process.env)[ORCA_BROWSER_SIDECAR_ENV]
  if (rawEnv === undefined || rawEnv.trim().length === 0) {
    return DEFAULT_ORCAD_BROWSER_SIDECAR_MODE
  }
  return parseOrcadBrowserSidecarMode(rawEnv, ORCA_BROWSER_SIDECAR_ENV)
}

/**
 * Parse ORCA_BROWSER_IDLE_TIMEOUT_MS:
 * - unset or blank: default 5 minutes
 * - "0": null (idle shutdown disabled)
 * - positive integer: clamped to [1_000, 86_400_000]
 * - invalid/negative/non-integer: default with a warning
 */
export function parseOrcadBrowserIdleTimeoutMs(env: NodeJS.ProcessEnv = process.env): {
  idleTimeoutMs: number | null
  warning: string | null
} {
  const raw = env[ORCA_BROWSER_IDLE_TIMEOUT_ENV]
  if (raw === undefined || raw.trim().length === 0) {
    return { idleTimeoutMs: DEFAULT_ORCAD_BROWSER_IDLE_TIMEOUT_MS, warning: null }
  }
  const trimmed = raw.trim()
  if (trimmed === '0') {
    return { idleTimeoutMs: null, warning: null }
  }
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed)
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      const clamped = Math.min(
        Math.max(parsed, MIN_ORCAD_BROWSER_IDLE_TIMEOUT_MS),
        MAX_ORCAD_BROWSER_IDLE_TIMEOUT_MS
      )
      return { idleTimeoutMs: clamped, warning: null }
    }
  }
  return {
    idleTimeoutMs: DEFAULT_ORCAD_BROWSER_IDLE_TIMEOUT_MS,
    warning: `Ignoring invalid ${ORCA_BROWSER_IDLE_TIMEOUT_ENV}="${raw}"; using default ${DEFAULT_ORCAD_BROWSER_IDLE_TIMEOUT_MS}ms.`
  }
}
