import { collapsedPrefix, sliceAtCodeUnitLimit } from '../../../text/surrogate-safe-text-slice'

export const PICKER_DESCRIPTION_MAX_CHARS = 240
export const PICKER_ARGUMENT_HINT_MAX_CHARS = 80
export const PICKER_DISPLAY_NAME_MAX_CHARS = 120

/** Bound picker prose to one normalized line of at most `maxChars` code units so skills.discover and agentSession.commands match identically. */
export function boundPickerText(
  value: string | null | undefined,
  maxChars = PICKER_DESCRIPTION_MAX_CHARS
): string | undefined {
  if (!value) {
    return undefined
  }
  const collapsed = collapsedPrefix(value, maxChars)
  if (!collapsed) {
    return undefined
  }
  const bounded = sliceAtCodeUnitLimit(collapsed, maxChars).trimEnd()
  return bounded || undefined
}
