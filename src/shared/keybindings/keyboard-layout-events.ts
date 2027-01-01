export const KEYBOARD_LAYOUT_CHANGED_CHANNEL = 'app:keyboardLayoutChanged'
export const MAC_SHORTCUT_LAYOUT_CHANNEL = 'app:macShortcutLayout'

export type KeyboardLayoutChangeEvent = {
  phase: 'invalidated' | 'refresh'
  generation: number
}
