/** Where a system-wide shortcut stands with the desktop (xdg-desktop-portal GlobalShortcuts). */
export type GlobalShortcutStatus =
  | { state: 'off' }
  | { state: 'registering' }
  | {
      state: 'registered'
      /** The keys as the desktop names them; empty when it assigned none. */
      trigger: string
      canConfigure: boolean
    }
  | { state: 'no-portal' }
  | { state: 'declined' }
  | { state: 'failed' }

export type GlobalShortcutEdge = 'press' | 'release'
