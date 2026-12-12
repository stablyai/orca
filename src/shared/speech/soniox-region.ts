/** Soniox data-residency regions; a key works only in the region of the project that issued it. */
export const SONIOX_REGIONS = ['us', 'eu', 'jp', 'in'] as const

export type SonioxRegion = (typeof SONIOX_REGIONS)[number]

/** Keys saved before regions existed were made for the global (US) endpoint. */
export const DEFAULT_SONIOX_REGION: SonioxRegion = 'us'

export function isSonioxRegion(value: unknown): value is SonioxRegion {
  return typeof value === 'string' && (SONIOX_REGIONS as readonly string[]).includes(value)
}

/** Real-time host per region, from https://soniox.com/docs/stt/data-residency. */
export function sonioxRealtimeUrl(region: SonioxRegion): string {
  const host = region === 'us' ? 'stt-rt.soniox.com' : `stt-rt.${region}.soniox.com`
  return `wss://${host}/transcribe-websocket`
}
