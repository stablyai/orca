import type { VoiceSettings } from '../speech-types'

/** The shortcut's behaviour; Auto is Toggle plus hold-to-record, so builds that only know Toggle still toggle. */
export type DictationShortcutMode = 'auto' | 'hold' | 'toggle'

// Loose so a phone's salvaged host reply reads the same way as stored settings.
type StoredDictationMode = { dictationMode?: string; dictationHoldToRecord?: boolean }

export function dictationShortcutMode(
  voice: StoredDictationMode | null | undefined
): DictationShortcutMode {
  if (voice?.dictationMode === 'hold') {
    return 'hold'
  }
  return voice?.dictationHoldToRecord === false ? 'toggle' : 'auto'
}

export function dictationShortcutModeSettings(
  mode: DictationShortcutMode
): Pick<VoiceSettings, 'dictationMode' | 'dictationHoldToRecord'> {
  return mode === 'hold'
    ? { dictationMode: 'hold', dictationHoldToRecord: false }
    : { dictationMode: 'toggle', dictationHoldToRecord: mode === 'auto' }
}

// Auto: a press held this long records until release; a shorter tap leaves dictation running.
export const AUTO_HOLD_THRESHOLD_MS = 300

/** What a new press of the shortcut does, wherever the press was caught. */
export function dictationShortcutPressAction(
  mode: DictationShortcutMode,
  dictationUnderway: boolean
): 'toggle' | 'stop' | 'start' {
  if (mode === 'toggle') {
    return 'toggle'
  }
  return mode === 'auto' && dictationUnderway ? 'stop' : 'start'
}

/** Whether releasing the shortcut ends the dictation its press started. */
export function dictationShortcutReleaseStops(
  mode: DictationShortcutMode,
  startedDictation: boolean,
  heldMs: number
): boolean {
  return (
    mode === 'hold' || (mode === 'auto' && startedDictation && heldMs >= AUTO_HOLD_THRESHOLD_MS)
  )
}
