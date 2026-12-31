import type { KeyboardLayoutSnapshot } from './keyboard-layout-snapshot'

export type MacShortcutLayout = KeyboardLayoutSnapshot['keyCharacters'] | undefined

// Undefined while the layout is unknown (web, no helper, mid-switch); Option chords then match by physical key.
let currentLayout: MacShortcutLayout

export function getMacShortcutLayout(): MacShortcutLayout {
  return currentLayout
}

export function setMacShortcutLayout(layout: MacShortcutLayout): void {
  currentLayout = layout
}
