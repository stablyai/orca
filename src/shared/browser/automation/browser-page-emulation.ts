const BROWSER_MEDIA_COLOR_SCHEMES = ['dark', 'light'] as const
const BROWSER_MEDIA_REDUCED_MOTIONS = ['reduce', 'no-preference'] as const
const BROWSER_MEDIA_FORCED_COLORS = ['active', 'none'] as const
const BROWSER_MEDIA_RESET = 'reset' as const

export type BrowserMediaColorScheme = (typeof BROWSER_MEDIA_COLOR_SCHEMES)[number]
type BrowserMediaReducedMotion = (typeof BROWSER_MEDIA_REDUCED_MOTIONS)[number]
type BrowserMediaForcedColors = (typeof BROWSER_MEDIA_FORCED_COLORS)[number]

export type BrowserMediaEmulationState = {
  colorScheme?: BrowserMediaColorScheme
  reducedMotion?: BrowserMediaReducedMotion
  forcedColors?: BrowserMediaForcedColors
}

export type BrowserSetMediaInput = {
  colorScheme?: string
  reducedMotion?: string
  forcedColors?: string
  reset?: boolean
}

type BrowserMediaEmulationPatch = {
  resetAll: boolean
  colorScheme?: BrowserMediaColorScheme | null
  reducedMotion?: BrowserMediaReducedMotion | null
  forcedColors?: BrowserMediaForcedColors | null
}

export type BrowserSetMediaResult = {
  colorScheme: BrowserMediaColorScheme | null
  reducedMotion: BrowserMediaReducedMotion | null
  forcedColors: BrowserMediaForcedColors | null
  reset?: true
}

export type BrowserSetTimezoneInput = {
  timezone?: string
  reset?: boolean
}

export type BrowserSetTimezoneResult = { timezone: string } | { reset: true }

type CdpEmulatedMediaFeature = {
  name: 'prefers-color-scheme' | 'prefers-reduced-motion' | 'forced-colors'
  value: string
}

const IANA_TIMEZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+\-/]*$/
const MAX_TIMEZONE_LENGTH = 128

function parseMediaFeature<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  flagName: string
): { ok: true; value: T | null | undefined } | { ok: false; message: string } {
  if (value === undefined) {
    return { ok: true, value: undefined }
  }
  if (value === BROWSER_MEDIA_RESET) {
    return { ok: true, value: null }
  }
  const matched = allowed.find((candidate) => candidate === value)
  if (matched !== undefined) {
    return { ok: true, value: matched }
  }
  return {
    ok: false,
    message: `Unsupported --${flagName}: ${JSON.stringify(value)} (expected ${allowed.join(', ')}, or ${BROWSER_MEDIA_RESET})`
  }
}

export function parseBrowserSetMediaInput(
  input: BrowserSetMediaInput
): { ok: true; patch: BrowserMediaEmulationPatch } | { ok: false; message: string } {
  const hasFeatureFlag =
    input.colorScheme !== undefined ||
    input.reducedMotion !== undefined ||
    input.forcedColors !== undefined
  if (input.reset === true) {
    if (hasFeatureFlag) {
      return {
        ok: false,
        message: '--reset takes no --color-scheme, --reduced-motion, or --forced-colors'
      }
    }
    return { ok: true, patch: { resetAll: true } }
  }
  // Preserve bare `set media` (no flags) as a full media reset for existing callers.
  if (!hasFeatureFlag) {
    return { ok: true, patch: { resetAll: true } }
  }
  const colorScheme = parseMediaFeature(
    input.colorScheme,
    BROWSER_MEDIA_COLOR_SCHEMES,
    'color-scheme'
  )
  if (!colorScheme.ok) {
    return colorScheme
  }
  const reducedMotion = parseMediaFeature(
    input.reducedMotion,
    BROWSER_MEDIA_REDUCED_MOTIONS,
    'reduced-motion'
  )
  if (!reducedMotion.ok) {
    return reducedMotion
  }
  const forcedColors = parseMediaFeature(
    input.forcedColors,
    BROWSER_MEDIA_FORCED_COLORS,
    'forced-colors'
  )
  if (!forcedColors.ok) {
    return forcedColors
  }
  return {
    ok: true,
    patch: {
      resetAll: false,
      colorScheme: colorScheme.value,
      reducedMotion: reducedMotion.value,
      forcedColors: forcedColors.value
    }
  }
}

export function mergeBrowserMediaEmulation(
  current: BrowserMediaEmulationState,
  patch: BrowserMediaEmulationPatch
): BrowserMediaEmulationState {
  if (patch.resetAll) {
    return {}
  }
  const next: BrowserMediaEmulationState = { ...current }
  if (patch.colorScheme === null) {
    delete next.colorScheme
  } else if (patch.colorScheme !== undefined) {
    next.colorScheme = patch.colorScheme
  }
  if (patch.reducedMotion === null) {
    delete next.reducedMotion
  } else if (patch.reducedMotion !== undefined) {
    next.reducedMotion = patch.reducedMotion
  }
  if (patch.forcedColors === null) {
    delete next.forcedColors
  } else if (patch.forcedColors !== undefined) {
    next.forcedColors = patch.forcedColors
  }
  return next
}

export function hasAnyBrowserMediaEmulation(state: BrowserMediaEmulationState): boolean {
  return (
    state.colorScheme !== undefined ||
    state.reducedMotion !== undefined ||
    state.forcedColors !== undefined
  )
}

export function buildCdpEmulatedMediaFeatures(
  media: BrowserMediaEmulationState,
  siteColorScheme?: BrowserMediaColorScheme
): CdpEmulatedMediaFeature[] {
  const features: CdpEmulatedMediaFeature[] = []
  const effectiveColorScheme = media.colorScheme ?? siteColorScheme
  if (effectiveColorScheme !== undefined) {
    features.push({ name: 'prefers-color-scheme', value: effectiveColorScheme })
  }
  if (media.reducedMotion !== undefined) {
    features.push({ name: 'prefers-reduced-motion', value: media.reducedMotion })
  }
  if (media.forcedColors !== undefined) {
    features.push({ name: 'forced-colors', value: media.forcedColors })
  }
  return features
}

export function formatBrowserSetMediaResult(
  media: BrowserMediaEmulationState,
  resetAll: boolean
): BrowserSetMediaResult {
  return {
    colorScheme: media.colorScheme ?? null,
    reducedMotion: media.reducedMotion ?? null,
    forcedColors: media.forcedColors ?? null,
    ...(resetAll ? { reset: true } : {})
  }
}

function isValidBrowserTimeZone(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_TIMEZONE_LENGTH ||
    value !== value.trim() ||
    !IANA_TIMEZONE_PATTERN.test(value) ||
    value.includes('//') ||
    value.endsWith('/')
  ) {
    return false
  }
  try {
    const resolved = new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions()
      .timeZone
    // Reject wrong-case spellings (e.g. `america/los_angeles`) that Chromium ICU rejects.
    if (resolved.toLowerCase() === value.toLowerCase() && resolved !== value) {
      return false
    }
    return true
  } catch {
    return false
  }
}

export function parseBrowserSetTimezoneInput(
  input: BrowserSetTimezoneInput
): { ok: true; timezone: string | null } | { ok: false; message: string } {
  if (input.reset === true) {
    if (input.timezone !== undefined) {
      return { ok: false, message: '--reset takes no --timezone' }
    }
    return { ok: true, timezone: null }
  }
  if (input.timezone === undefined) {
    return { ok: false, message: 'Specify --timezone <IANA> or --reset' }
  }
  if (!isValidBrowserTimeZone(input.timezone)) {
    return {
      ok: false,
      message: `Unsupported --timezone: ${JSON.stringify(input.timezone)} (expected an IANA time zone ID like America/Los_Angeles or UTC)`
    }
  }
  return { ok: true, timezone: input.timezone }
}

/** True when a `browser.setMedia` call relies on features older hosts would strip or reject. */
export function usesExtendedMediaEmulation(params: {
  colorScheme?: unknown
  reducedMotion?: unknown
  forcedColors?: unknown
  reset?: unknown
}): boolean {
  return (
    params.forcedColors !== undefined ||
    params.reset === true ||
    params.colorScheme === BROWSER_MEDIA_RESET ||
    params.reducedMotion === BROWSER_MEDIA_RESET
  )
}
