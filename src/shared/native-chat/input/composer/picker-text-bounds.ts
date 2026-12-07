import { stripUnsafeDisplayCharacters } from '../../../text/display-text-safety'
import { sliceAtCodeUnitLimit } from '../../../text/surrogate-safe-text-slice'

/** Maximum display description code units rendered in slash-command and skill pickers. */
export const PICKER_DESCRIPTION_MAX_CHARS = 240

/** Maximum display argument-hint code units rendered in slash-command pickers. */
export const PICKER_ARGUMENT_HINT_MAX_CHARS = 80

/** Match picker display truncation identically across host projections and client matching. */
export function boundPickerText(value: string, maxLength: number): string {
  return sliceAtCodeUnitLimit(stripUnsafeDisplayCharacters(value), maxLength)
}
