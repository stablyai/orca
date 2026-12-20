import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { PrioritySemaphore } from '../../concurrency/priority-semaphore'
import {
  AUDIO_WAVEFORM_MAX_SECONDS,
  decodeAudioWaveform,
  FLAT_AUDIO_WAVEFORM
} from './audio-waveform'

// One at a time: each decode holds a whole file's samples.
const waveformDecodes = new PrioritySemaphore(1)

/** An `<audio>` element's playback and waveform. `readBytes` gives null for audio too large to draw;
 *  with `drawOnPlay`, it is not read until the first play. */
export function useAudioTimeline(
  src: string | undefined,
  readBytes: (src: string, signal: AbortSignal) => Promise<ArrayBuffer | null>,
  drawOnPlay = false
) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [played, setPlayed] = useState(false)
  const [drawn, setDrawn] = useState<{ src: string; bars: readonly number[] }>()
  const read = useEffectEvent(readBytes)
  const wanted =
    duration > 0 && duration <= AUDIO_WAVEFORM_MAX_SECONDS && (played || !drawOnPlay)
      ? src
      : undefined
  useEffect(() => {
    if (!wanted) {
      return
    }
    const controller = new AbortController()
    void (async () => {
      const release = await waveformDecodes.acquire(0, controller.signal)
      try {
        const bytes = await read(wanted, controller.signal)
        const bars = bytes && !controller.signal.aborted ? await decodeAudioWaveform(bytes) : null
        if (bars && !controller.signal.aborted) {
          setDrawn({ src: wanted, bars })
        }
      } finally {
        release()
      }
      // Audio that can't be drawn still plays on the flat timeline.
    })().catch(() => undefined)
    return () => controller.abort()
  }, [wanted])

  return {
    audioRef,
    time,
    duration,
    playing,
    bars: src && drawn?.src === src ? drawn.bars : FLAT_AUDIO_WAVEFORM,
    toggle: (): void => {
      const audio = audioRef.current
      if (audio?.paused) {
        // A file that can't play reports through the element's error event.
        audio.play().catch(() => undefined)
      } else {
        audio?.pause()
      }
    },
    seek: (to: number): void => {
      if (audioRef.current) {
        audioRef.current.currentTime = to
        setTime(to)
      }
    },
    audioProps: {
      src,
      preload: 'metadata',
      onPlay: (): void => {
        setPlaying(true)
        setPlayed(true)
      },
      onPause: (): void => setPlaying(false),
      onTimeUpdate: (): void => setTime(audioRef.current?.currentTime ?? 0),
      onDurationChange: (): void => {
        const length = audioRef.current?.duration ?? 0
        setDuration(Number.isFinite(length) ? length : 0)
      }
    } as const
  }
}
