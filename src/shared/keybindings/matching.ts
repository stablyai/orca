import type {
  KeybindingActionId,
  KeybindingInput,
  KeybindingOverrides,
  KeybindingMatchOptions
} from './types'
import type { KeyboardLayoutKeyMap } from './keyboard-layout-snapshot'
import {
  DEFINITIONS_BY_ID,
  DIGIT_INDEX_KEY_PATTERN,
  KEYBINDING_DEFINITIONS,
  getKeybindingPlatform,
  isDigitIndexActionId
} from './definitions'
import { canonicalizeParsedKeybinding, hasModifier, parseKeybinding } from './parser'
import { normalizeKeybindingWithOptions } from './normalization'
import { reconstructedMacShiftedKeyTokenFromInput } from './input-key-identities'
import { digitKeyMatches, getKeybindingConflictIdentity, platformModifiers } from './matching-key'
import {
  getDefaultBindings,
  getEffectiveKeybindingsForAction,
  getEffectiveKeybindingsForDefinition,
  keybindingIsActiveInContext
} from './effective'

export { keybindingMatchesInput } from './matching-input'
import { keybindingMatchesInput } from './matching-input'

function hasExplicitOverride(
  overrides: KeybindingOverrides | undefined,
  actionId: KeybindingActionId
): boolean {
  return (
    overrides !== undefined &&
    Object.hasOwn(overrides, actionId) &&
    Array.isArray(overrides[actionId])
  )
}

function isPrimaryUnshiftedEqualBinding(binding: string, platform: NodeJS.Platform): boolean {
  const parsed = parseKeybinding(binding)
  if (!parsed || parsed.doubleTapModifier || parsed.key !== 'Equal') {
    return false
  }
  const modifiers = platformModifiers(parsed, platform)
  const isMac = getKeybindingPlatform(platform) === 'darwin'
  return (
    modifiers.meta === isMac && modifiers.control === !isMac && !modifiers.alt && !modifiers.shift
  )
}

function digitIndexBindingsMatchRawInput(
  bindings: readonly string[],
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  const digit = digitFromInput(input, platform, null)
  if (!digit) {
    return false
  }
  for (const binding of bindings) {
    const parsed = parseKeybinding(binding)
    if (!parsed || parsed.doubleTapModifier || !DIGIT_INDEX_KEY_PATTERN.test(parsed.key)) {
      continue
    }
    const candidate = canonicalizeParsedKeybinding({ ...parsed, key: digit })
    if (keybindingMatchesInput(candidate, input, platform, null)) {
      return true
    }
  }
  return false
}

const KNOWN_DEFINITION_IDS = new Set<string>(
  KEYBINDING_DEFINITIONS.map((definition) => definition.id)
)

// Why: zoom.in intercepts in main before renderer shortcuts, so layout-rebuilt or shifted-'=' fallbacks yield to any other action's binding for the pressed chord (#72987).
function otherActionClaimsInput(
  excludedActionId: KeybindingActionId,
  input: KeybindingInput,
  platform: NodeJS.Platform,
  overrides: KeybindingOverrides | undefined,
  extraOverrideConflictIdentity: string | null
): boolean {
  const claims = (
    isDigitIndex: boolean,
    bindings: readonly string[],
    isExplicitOverride: boolean
  ): boolean => {
    if (
      extraOverrideConflictIdentity !== null &&
      isExplicitOverride &&
      bindings.some(
        (binding) =>
          getKeybindingConflictIdentity(binding, platform) === extraOverrideConflictIdentity
      )
    ) {
      return true
    }
    if (isDigitIndex) {
      return digitIndexBindingsMatchRawInput(bindings, input, platform)
    }
    return bindings.some((binding) => keybindingMatchesInput(binding, input, platform, null))
  }

  for (const definition of KEYBINDING_DEFINITIONS) {
    if (definition.id === excludedActionId) {
      continue
    }
    const bindings = getEffectiveKeybindingsForDefinition(definition, platform, overrides)
    if (
      claims(
        isDigitIndexActionId(definition.id),
        bindings,
        hasExplicitOverride(overrides, definition.id)
      )
    ) {
      return true
    }
  }
  if (overrides) {
    for (const [rawActionId, rawBindings] of Object.entries(overrides)) {
      if (
        rawActionId === excludedActionId ||
        KNOWN_DEFINITION_IDS.has(rawActionId) ||
        !Array.isArray(rawBindings)
      ) {
        continue
      }
      const normalizedBindings = rawBindings.flatMap((binding) => {
        const normalized = normalizeKeybindingWithOptions(binding)
        return normalized.ok ? [normalized.value] : []
      })
      if (claims(false, normalizedBindings, true)) {
        return true
      }
    }
  }
  return false
}

function matchesYieldingShiftedEqualZoomIn(
  effectiveBindings: readonly string[],
  input: KeybindingInput,
  platform: NodeJS.Platform,
  overrides: KeybindingOverrides | undefined,
  options: KeybindingMatchOptions
): boolean {
  // Why: '=' requires Shift on JIS/German/Swiss/Nordic layouts; let Mod+Equal match shifted '=' without stealing any other action's Mod+Shift+Equal or raw chord.
  if (
    !hasModifier(input, 'shift') ||
    !keybindingMatchesInput('Mod+Shift+Equal', input, platform, options.keyboardLayout) ||
    !effectiveBindings.some((binding) => isPrimaryUnshiftedEqualBinding(binding, platform))
  ) {
    return false
  }
  return !otherActionClaimsInput(
    'zoom.in',
    input,
    platform,
    overrides,
    getKeybindingConflictIdentity('Mod+Shift+Equal', platform)
  )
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
  if (!keybindingIsActiveInContext(definition, options)) {
    return false
  }
  const effectiveBindings = getEffectiveKeybindingsForAction(actionId, platform, overrides)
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
    if (
      actionId === 'zoom.in' &&
      otherActionClaimsInput('zoom.in', input, platform, overrides, null)
    ) {
      return false
    }
    return true
  }
  if (actionId === 'zoom.in') {
    return matchesYieldingShiftedEqualZoomIn(effectiveBindings, input, platform, overrides, options)
  }
  return false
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
  const digit = digitFromInput(input, platform, options.keyboardLayout)
  if (!digit) {
    return null
  }
  for (const binding of getEffectiveKeybindingsForAction(actionId, platform, overrides)) {
    const parsed = parseKeybinding(binding)
    if (!parsed || parsed.doubleTapModifier || !DIGIT_INDEX_KEY_PATTERN.test(parsed.key)) {
      continue
    }
    const candidate = canonicalizeParsedKeybinding({ ...parsed, key: digit })
    if (keybindingMatchesInput(candidate, input, platform, options.keyboardLayout)) {
      return Number(digit) - 1
    }
  }
  return null
}
