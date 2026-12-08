export type PressAndHoldMode = 'repeat' | 'accent-menu'
/** `active` is the mode this launch runs with (null when unknown); `pending` applies on next launch. */
export type PressAndHoldModeState = { active: PressAndHoldMode | null; pending: PressAndHoldMode }
