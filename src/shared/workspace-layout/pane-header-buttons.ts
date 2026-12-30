/** Pane header buttons a person can hide. The chat's terminal copy keeps its own older setting. */
export const HIDEABLE_PANE_HEADER_BUTTONS = ['hand_off', 'resume_in_chat', 'split'] as const
export type HideablePaneHeaderButton = (typeof HIDEABLE_PANE_HEADER_BUTTONS)[number]

export type PaneHeaderSettings = {
  /** Buttons hidden from every terminal and chat header. Absent means none. */
  paneHeaderHiddenButtons?: HideablePaneHeaderButton[]
}

const NONE_HIDDEN: readonly HideablePaneHeaderButton[] = []

export function hiddenPaneHeaderButtons(
  settings: PaneHeaderSettings | null | undefined
): readonly HideablePaneHeaderButton[] {
  const hidden = settings?.paneHeaderHiddenButtons
  return Array.isArray(hidden) ? hidden : NONE_HIDDEN
}
