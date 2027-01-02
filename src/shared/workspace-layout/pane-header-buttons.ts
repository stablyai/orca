/** Pane header buttons a person can hide. The chat's terminal copy keeps its own older setting. */
export const HIDEABLE_PANE_HEADER_BUTTONS = [
  'hand_off',
  'resume_in_chat',
  'split',
  'chat_settings',
  'show_terminal',
  'remove_title',
  'move_earlier',
  'move_later'
] as const
export type HideablePaneHeaderButton = (typeof HIDEABLE_PANE_HEADER_BUTTONS)[number]

export type PaneHeaderSettings = {
  paneHeaderOverflowMigrated?: boolean
  paneHeaderPinnedButtons?: HideablePaneHeaderButton[]
  /** Legacy visibility for hand-off, resume and split. */
  paneHeaderHiddenButtons?: HideablePaneHeaderButton[]
}

const DEFAULT_PINNED: readonly HideablePaneHeaderButton[] = ['split']

export function pinnedPaneHeaderButtons(
  settings: PaneHeaderSettings | null | undefined
): readonly HideablePaneHeaderButton[] {
  if (Array.isArray(settings?.paneHeaderPinnedButtons)) {
    return settings.paneHeaderPinnedButtons
  }
  return DEFAULT_PINNED
}

/** The first overflow build copied visible legacy actions to the front, then appended user pins. */
export function upgradedPaneHeaderPins(
  settings: PaneHeaderSettings
): HideablePaneHeaderButton[] | undefined {
  const { paneHeaderHiddenButtons: hidden, paneHeaderPinnedButtons: pins } = settings
  if (!Array.isArray(hidden)) {
    return pins
  }
  if (!Array.isArray(pins)) {
    return hidden.includes('split') ? [] : undefined
  }
  let inherited = 0
  for (const id of ['hand_off', 'resume_in_chat'] as const) {
    if (!hidden.includes(id) && pins[inherited] === id) {
      inherited++
    }
  }
  return pins.slice(inherited)
}
