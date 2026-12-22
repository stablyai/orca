/** Larger or longer audio keeps a flat timeline: decoding holds every sample in memory. */
export const AUDIO_WAVEFORM_MAX_BYTES = 16 * 1024 * 1024
export const AUDIO_WAVEFORM_MAX_SECONDS = 20 * 60
const BAR_COUNT = 64
const DECODE_SAMPLE_RATE = 8000
const QUIETEST_BAR = 0.08

export const FLAT_AUDIO_WAVEFORM: readonly number[] = Array.from(
  { length: BAR_COUNT },
  () => QUIETEST_BAR
)

/** Each bar's height from 0 to 1, scaled so the loudest part fills the timeline. */
export function audioWaveformBars(samples: Float32Array): readonly number[] {
  const peaks = FLAT_AUDIO_WAVEFORM.map((_, bar) => {
    const end = Math.floor(((bar + 1) * samples.length) / BAR_COUNT)
    let peak = 0
    for (let at = Math.floor((bar * samples.length) / BAR_COUNT); at < end; at += 1) {
      peak = Math.max(peak, Math.abs(samples[at]!))
    }
    return peak
  })
  const loudest = Math.max(...peaks)
  return loudest > 0
    ? peaks.map((peak) => Math.max(QUIETEST_BAR, peak / loudest))
    : FLAT_AUDIO_WAVEFORM
}

export async function decodeAudioWaveform(bytes: ArrayBuffer): Promise<readonly number[]> {
  const decoded = await new OfflineAudioContext(1, 1, DECODE_SAMPLE_RATE).decodeAudioData(bytes)
  return audioWaveformBars(decoded.getChannelData(0))
}

/** One stroke per bar, centered, for a `0 0 64 1` view box. */
export function audioWaveformPath(bars: readonly number[]): string {
  return bars.map((height, at) => `M${at + 0.5} ${(1 - height) / 2}V${(1 + height) / 2}`).join('')
}

/** `m:ss`, or `h:mm:ss` from an hour. */
export function formatAudioTime(seconds: number): string {
  const whole = Math.floor(seconds)
  const tail = String(whole % 60).padStart(2, '0')
  const minutes = Math.floor(whole / 60)
  return minutes < 60
    ? `${minutes}:${tail}`
    : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${tail}`
}
