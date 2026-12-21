export const NATIVE_CHAT_VISUAL_DISPLAY_MODES = [
  'inline',
  'browser-tab',
  'system-browser',
  'off'
] as const

export type NativeChatVisualDisplayMode = (typeof NATIVE_CHAT_VISUAL_DISPLAY_MODES)[number]

export function isNativeChatVisualDisplayMode(
  value: unknown
): value is NativeChatVisualDisplayMode {
  return (
    value === 'inline' || value === 'browser-tab' || value === 'system-browser' || value === 'off'
  )
}

export function normalizeNativeChatVisualDisplayMode(value: unknown): NativeChatVisualDisplayMode {
  return isNativeChatVisualDisplayMode(value) ? value : 'inline'
}

/** Resolves the effective display mode, honoring legacy `nativeChatInlineVisuals: false` when absent. */
export function resolveNativeChatVisualDisplayMode(
  settings:
    | {
        readonly nativeChatVisualDisplayMode?: unknown
        readonly nativeChatInlineVisuals?: unknown
      }
    | null
    | undefined
): NativeChatVisualDisplayMode {
  if (isNativeChatVisualDisplayMode(settings?.nativeChatVisualDisplayMode)) {
    return settings.nativeChatVisualDisplayMode
  }
  if (settings?.nativeChatInlineVisuals === false) {
    return 'off'
  }
  return 'inline'
}

/** Returns whether new native-chat sessions should be instructed to create visuals. */
export function nativeChatVisualsEnabled(
  settings:
    | {
        readonly nativeChatVisualDisplayMode?: unknown
        readonly nativeChatInlineVisuals?: unknown
      }
    | null
    | undefined
): boolean {
  return resolveNativeChatVisualDisplayMode(settings) !== 'off'
}

/**
 * Keeps `nativeChatVisualDisplayMode` and legacy `nativeChatInlineVisuals` synchronized on write:
 * - Writing `nativeChatVisualDisplayMode` validates it (invalid -> `'inline'`) and sets `nativeChatInlineVisuals = mode !== 'off'`.
 * - Writing legacy `nativeChatInlineVisuals` alone syncs `nativeChatVisualDisplayMode` (`false` -> `'off'`; `true` -> `'inline'` only when previously `'off'`).
 */
export function normalizeNativeChatVisualSettingsUpdate(
  updates: {
    readonly nativeChatVisualDisplayMode?: unknown
    readonly nativeChatInlineVisuals?: unknown
  },
  currentSettings?: {
    readonly nativeChatVisualDisplayMode?: unknown
    readonly nativeChatInlineVisuals?: unknown
  } | null
): {
  nativeChatVisualDisplayMode?: NativeChatVisualDisplayMode
  nativeChatInlineVisuals?: boolean
} {
  if ('nativeChatVisualDisplayMode' in updates) {
    const mode = normalizeNativeChatVisualDisplayMode(updates.nativeChatVisualDisplayMode)
    return {
      nativeChatVisualDisplayMode: mode,
      nativeChatInlineVisuals: mode !== 'off'
    }
  }
  if ('nativeChatInlineVisuals' in updates) {
    const enabled = updates.nativeChatInlineVisuals !== false
    if (!enabled) {
      return {
        nativeChatVisualDisplayMode: 'off',
        nativeChatInlineVisuals: false
      }
    }
    const currentMode = resolveNativeChatVisualDisplayMode(currentSettings)
    return {
      nativeChatVisualDisplayMode: currentMode === 'off' ? 'inline' : currentMode,
      nativeChatInlineVisuals: true
    }
  }
  return {}
}
