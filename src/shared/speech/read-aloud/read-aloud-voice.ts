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
type InstalledVoice = VoiceLike & { lang: string; default: boolean; localService: boolean }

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

/**
 * The on-device voice to read with: null leaves it to the system default, undefined means none is safe to use.
 * Reply text must not reach a network voice, so the default is only trusted when every voice is on-device.
 */
export function pickOnDeviceVoice<V extends InstalledVoice>(
  voices: readonly V[],
  saved: { voiceURI?: string | null; voiceName?: string | null },
  language: string
): V | null | undefined {
  const onDevice = voices.filter((voice) => voice.localService)
  const savedVoice = findReadAloudVoice(onDevice, saved.voiceURI, saved.voiceName)
  if (savedVoice || onDevice.length === 0) {
    return savedVoice ?? undefined
  }
  if (onDevice.length === voices.length) {
    return null
  }
  const primary = (tag: string): string => tag.split(/[-_]/)[0].toLowerCase()
  return (
    onDevice.find((voice) => voice.default) ??
    onDevice.find((voice) => primary(voice.lang) === primary(language)) ??
    onDevice[0]
  )
}
