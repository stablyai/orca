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
  const hidden = settings?.paneHeaderHiddenButtons
  if (!Array.isArray(hidden)) {
    return DEFAULT_PINNED
  }
  return (['hand_off', 'resume_in_chat', 'split'] as const).filter(
    (button) => !hidden.includes(button)
  )
}
