import type { KeybindingActionId } from '../keybindings/types'
import type { VoiceSettings } from '../speech/speech-types'

export type DesktopShortcutSettings = {
  voice?: Pick<VoiceSettings, 'enabled' | 'dictationShortcutOutsideOrca'>
}

// Actions whose key the desktop can own; each names the setting that hands it over.
const DESKTOP_MANAGED_SHORTCUTS: Partial<
  Record<KeybindingActionId, (settings: DesktopShortcutSettings) => boolean>
> = {
  'voice.dictation': ({ voice }) =>
    voice?.enabled === true && voice.dictationShortcutOutsideOrca === true
}

/** True when the desktop owns this shortcut, so Orca neither acts on its key in a window nor edits it. */
export function isShortcutManagedByDesktop(
  actionId: KeybindingActionId,
  settings: DesktopShortcutSettings | null | undefined,
  platform: NodeJS.Platform
): boolean {
  return (
    platform === 'linux' &&
    settings != null &&
    DESKTOP_MANAGED_SHORTCUTS[actionId]?.(settings) === true
  )
}
