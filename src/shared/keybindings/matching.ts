import type {
  KeybindingActionId,
  KeybindingDefinition,
  KeybindingInput,
  KeybindingOverrides,
  KeybindingMatchOptions
} from './types'
import { DEFINITIONS_BY_ID, DIGIT_INDEX_KEY_PATTERN, KEYBINDING_DEFINITIONS } from './definitions'
import { getKeybindingPlatform } from './definitions-support'
import { canonicalizeParsedKeybinding, hasModifier, parseKeybinding } from './parser'
import { digitKeyMatches } from './matching-key'
import {
  getDefaultBindings,
  getEffectiveKeybindingsForAction,
  keybindingIsActiveInContext
} from './effective'

export { keybindingMatchesInput } from './matching-input'
import { keybindingMatchesInput } from './matching-input'

const ACCENTED_LATIN_LETTER = /^(?!\p{ASCII})\p{Script=Latin}$/u

export function keybindingMatchesAction(
  actionId: KeybindingActionId,
  input: KeybindingInput,
  platform: NodeJS.Platform,
  overrides?: KeybindingOverrides,
  options: KeybindingMatchOptions = {}
): boolean {
  const definition = DEFINITIONS_BY_ID.get(actionId)
  if (!definition) {
    return false
  }
  if (!keybindingIsActiveInContext(definition, options)) {
    return false
  }
  return (
    getEffectiveKeybindingsForAction(actionId, platform, overrides).some((binding) =>
      keybindingMatchesInput(binding, input, platform)
    ) && !defaultChordTypesLetter(definition, input, platform)
  )
}

// Mac Option types letters (Polish Option+Z -> ż); a default chord leaves them to the text.
function defaultChordTypesLetter(
  definition: KeybindingDefinition,
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  return (
    getKeybindingPlatform(platform) === 'darwin' &&
    hasModifier(input, 'alt') &&
    !hasModifier(input, 'meta') &&
    !hasModifier(input, 'control') &&
    ACCENTED_LATIN_LETTER.test(input.key ?? '') &&
    getDefaultBindings(definition, platform).some((binding) =>
      keybindingMatchesInput(binding, input, platform)
    )
  )
}

// Why: decided from the definition and the pressed chord, so re-saving a default never takes it from the field.
export function keybindingRunsInTextField(
  actionId: KeybindingActionId,
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  const definition = DEFINITIONS_BY_ID.get(actionId)
  return (
    definition?.allowInTextField === 'non-default-chords' &&
    !getDefaultBindings(definition, platform).some((binding) =>
      keybindingMatchesInput(binding, input, platform)
    )
  )
}

export function keybindingRunsInChatPrompt(
  actionId: KeybindingActionId,
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  return (
    DEFINITIONS_BY_ID.get(actionId)?.runsInChatPrompt === true ||
    keybindingRunsInTextField(actionId, input, platform)
  )
}

export function digitFromInput(input: KeybindingInput, platform: NodeJS.Platform): string | null {
  for (let value = 1; value <= 9; value++) {
    const digit = String(value)
    if (digitKeyMatches(input, digit, platform)) {
      return digit
    }
  }
  return null
}

// Why these keys only: Linux AltGr types others (German '[' on Digit8), and Electron input does not report AltGr.
const UNSHIFTED_NUMBER_ROW_PUNCTUATION = /^['_+-]$/

function digitFromAltPunctuation(
  input: KeybindingInput,
  platform: NodeJS.Platform,
  overrides?: KeybindingOverrides
): string | null {
  const code = input.code ?? ''
  if (
    platform === 'darwin' ||
    !/^Digit[1-9]$/.test(code) ||
    !hasModifier(input, 'alt') ||
    hasModifier(input, 'control') ||
    hasModifier(input, 'meta') ||
    hasModifier(input, 'shift') ||
    !UNSHIFTED_NUMBER_ROW_PUNCTUATION.test(input.key ?? '')
  ) {
    return null
  }
  // Main can consume the digit chord before the renderer sees its punctuation binding.
  const punctuationIsBound = KEYBINDING_DEFINITIONS.some(({ id }) =>
    keybindingMatchesAction(id, input, platform, overrides)
  )
  return punctuationIsBound ? null : code.slice(-1)
}

// Why: a digit-index row's representative chord fires for any 1-9 — reuse its modifiers with the pressed digit via the normal matcher.
export function matchKeybindingDigitIndex(
  actionId: KeybindingActionId,
  input: KeybindingInput,
  platform: NodeJS.Platform,
  overrides?: KeybindingOverrides,
  options: KeybindingMatchOptions = {}
): number | null {
  const definition = DEFINITIONS_BY_ID.get(actionId)
  if (!definition || !keybindingIsActiveInContext(definition, options)) {
    return null
  }
  const matchedDigit = digitFromInput(input, platform)
  const digit = matchedDigit ?? digitFromAltPunctuation(input, platform, overrides)
  if (!digit) {
    return null
  }
  // Why fresh object: DOM events keep altKey on the prototype, which a spread would drop; the fallback is Alt-only.
  const matchingInput = matchedDigit ? input : { key: digit, code: input.code, alt: true }
  for (const binding of getEffectiveKeybindingsForAction(actionId, platform, overrides)) {
    const parsed = parseKeybinding(binding)
    if (!parsed || parsed.doubleTapModifier || !DIGIT_INDEX_KEY_PATTERN.test(parsed.key)) {
      continue
    }
    const candidate = canonicalizeParsedKeybinding({ ...parsed, key: digit })
    if (keybindingMatchesInput(candidate, matchingInput, platform)) {
      return Number(digit) - 1
    }
  }
  return null
}
