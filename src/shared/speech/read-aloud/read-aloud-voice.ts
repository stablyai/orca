export const READ_ALOUD_RATE_MIN = 0.5
export const READ_ALOUD_RATE_MAX = 2
export const READ_ALOUD_RATE_STEP = 0.1
export const READ_ALOUD_RATE_DEFAULT = 1

/** Keeps a stored rate inside what every platform's speech engine accepts. */
export function clampReadAloudRate(rate: number | undefined): number {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) {
    return READ_ALOUD_RATE_DEFAULT
  }
  const clamped = Math.min(READ_ALOUD_RATE_MAX, Math.max(READ_ALOUD_RATE_MIN, rate))
  return Math.round(clamped / READ_ALOUD_RATE_STEP) * READ_ALOUD_RATE_STEP
}

type VoiceLike = { voiceURI: string; name: string }

/**
 * The installed voice matching the saved one, or null for the system default.
 * Falls back to the name because some engines regenerate voiceURI between launches.
 */
export function findReadAloudVoice<V extends VoiceLike>(
  voices: readonly V[],
  voiceURI: string | null | undefined,
  voiceName: string | null | undefined
): V | null {
  if (!voiceURI) {
    return null
  }
  return (
    voices.find((voice) => voice.voiceURI === voiceURI) ??
    (voiceName ? voices.find((voice) => voice.name === voiceName) : undefined) ??
    null
  )
}
