import type {
  KeybindingActionId,
  KeybindingDefinition,
  KeybindingInput,
  KeybindingOverrides,
  KeybindingMatchOptions
} from './types'
import type { KeyboardLayoutKeyMap } from './keyboard-layout-snapshot'
import { DEFINITIONS_BY_ID, DIGIT_INDEX_KEY_PATTERN } from './definitions'
import { canonicalizeParsedKeybinding, parseKeybinding } from './parser'
import { reconstructedMacShiftedKeyTokenFromInput } from './input-key-identities'
import { digitKeyMatches } from './matching-key'
import {
  getDefaultBindings,
  getEffectiveKeybindingsForAction,
  getEffectiveKeybindingsForDefinition,
  keybindingIsActiveInContext
} from './effective'
import { matchesYieldingShiftedEqualZoomIn, otherActionClaimsInput } from './matching-layout-yield'

export { keybindingMatchesInput } from './matching-input'
import { keybindingMatchesInput } from './matching-input'

export function keybindingMatchesDefinition(
  definition: KeybindingDefinition,
  input: KeybindingInput,
  platform: NodeJS.Platform,
  overrides?: KeybindingOverrides,
  options: KeybindingMatchOptions = {}
): boolean {
  if (!keybindingIsActiveInContext(definition, options)) {
    return false
  }
  const effectiveBindings = getEffectiveKeybindingsForDefinition(definition, platform, overrides)
  if (effectiveBindings.some((binding) => keybindingMatchesInput(binding, input, platform, null))) {
    return true
  }
  const reconstructedKey = reconstructedMacShiftedKeyTokenFromInput(
    input,
    platform,
    options.keyboardLayout
  )
  if (
    reconstructedKey !== null &&
    effectiveBindings.some((binding) =>
      keybindingMatchesInput(binding, input, platform, options.keyboardLayout)
    )
  ) {
    return !otherActionClaimsInput(definition, input, platform, overrides, options, null)
  }
  if (definition.id === 'zoom.in') {
    return matchesYieldingShiftedEqualZoomIn(
      definition,
      effectiveBindings,
      input,
      platform,
      overrides,
      options
    )
  }
  return false
}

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
  return keybindingMatchesDefinition(definition, input, platform, overrides, options)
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

export function digitFromInput(
  input: KeybindingInput,
  platform: NodeJS.Platform,
  keyboardLayout?: KeyboardLayoutKeyMap | null
): string | null {
  for (let value = 1; value <= 9; value++) {
    const digit = String(value)
    if (digitKeyMatches(input, digit, platform)) {
      return digit
    }
  }
  const reconstructed = reconstructedMacShiftedKeyTokenFromInput(input, platform, keyboardLayout)
  return reconstructed && DIGIT_INDEX_KEY_PATTERN.test(reconstructed) ? reconstructed : null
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
  const rawDigit = digitFromInput(input, platform, null)
  const reconstructedDigit =
    rawDigit === null
      ? reconstructedMacShiftedKeyTokenFromInput(input, platform, options.keyboardLayout)
      : null
  const digit =
    rawDigit ??
    (reconstructedDigit && DIGIT_INDEX_KEY_PATTERN.test(reconstructedDigit)
      ? reconstructedDigit
      : null)
  if (!digit) {
    return null
  }
  for (const binding of getEffectiveKeybindingsForAction(actionId, platform, overrides)) {
    const parsed = parseKeybinding(binding)
    if (!parsed || parsed.doubleTapModifier || !DIGIT_INDEX_KEY_PATTERN.test(parsed.key)) {
      continue
    }
    const candidate = canonicalizeParsedKeybinding({ ...parsed, key: digit })
    if (rawDigit !== null && keybindingMatchesInput(candidate, input, platform, null)) {
      return Number(digit) - 1
    }
    if (
      rawDigit === null &&
      keybindingMatchesInput(candidate, input, platform, options.keyboardLayout) &&
      !otherActionClaimsInput(definition, input, platform, overrides, options, null)
    ) {
      return Number(digit) - 1
    }
  }
  return null
}
