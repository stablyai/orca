import type { KeyboardLayoutSnapshot } from './keyboard-layout-snapshot'

export type MacShortcutLayout = KeyboardLayoutSnapshot['keyCharacters'] | null | undefined

// Undefined skips strict recording rejection (web or no native layout data); null marks a transient desktop gap.
let currentLayout: MacShortcutLayout

export function getMacShortcutLayout(): MacShortcutLayout {
  return currentLayout
}

export function setMacShortcutLayout(layout: MacShortcutLayout): void {
  currentLayout = layout
}
