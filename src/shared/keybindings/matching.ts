import type {
  KeybindingActionId,
  KeybindingDefinition,
  KeybindingInput,
  KeybindingOverrides,
  KeybindingMatchOptions
} from './types'
import { DEFINITIONS_BY_ID, DIGIT_INDEX_KEY_PATTERN, KEYBINDING_DEFINITIONS } from './definitions'
import { getKeybindingPlatform } from './definitions-support'
import { getMacShortcutLayout } from './mac-shortcut-layout'
import { canonicalizeParsedKeybinding, hasModifier, parseKeybinding } from './parser'
import {
  isPunctuationKeyToken,
  macOptionLayoutKeyToken,
  macOptionPositionKeyToken
} from './input-key-identities'
import { digitKeyMatches } from './matching-key'
import {
  getActiveKeybindingsInContext,
  getDefaultBindings,
  getEffectiveKeybindingsForAction,
  keybindingIsActiveInContext
} from './effective'

export { keybindingMatchesInput } from './matching-input'
import { keybindingMatchesInput } from './matching-input'

const ACCENTED_LATIN_LETTER = /^(?!\p{ASCII})\p{Script=Latin}$/u

// Shared with the Settings label, so the label cannot drift from what runs.
export function chordYieldsToTerminal(
  definition: KeybindingDefinition,
  chord: KeybindingInput,
  isDoubleTap: boolean
): boolean {
  return (
    definition.bareKeysYieldToTerminal === true &&
    !isDoubleTap &&
    !(['control', 'meta', 'alt'] as const).some((modifier) => hasModifier(chord, modifier))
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
  if (
    options.context === 'terminal' &&
    chordYieldsToTerminal(definition, input, Boolean(input.doubleTapModifier))
  ) {
    return false
  }
  const bindings = getActiveKeybindingsInContext(definition, platform, overrides, options)
  if (bindings.some((binding) => keybindingMatchesInput(binding, input, platform))) {
    return overrides?.[actionId] !== undefined || !macOptionTypesLetter(input, platform)
  }
  if (actionId !== 'zoom.in' || bindings.length === 0) {
    return false
  }
  const shifted = shiftedZoomInput(input, platform)
  if (!shifted) {
    return false
  }
  // On layouts where '=' requires Shift, Mod+Equal still zooms in.
  if (
    !bindings.some(
      (binding) =>
        keybindingMatchesInput(binding, shifted, platform) ||
        (shifted.key === '=' &&
          keybindingMatchesInput(binding, { ...shifted, shift: false }, platform))
    )
  ) {
    return false
  }

  // Keep the recorded key and explicit Shift+= shortcuts ahead of inferred zoom.
  return !KEYBINDING_DEFINITIONS.some((other) => {
    if (other.id === actionId) {
      return false
    }
    return getActiveKeybindingsInContext(other, platform, overrides, options).some(
      (binding) =>
        keybindingMatchesInput(binding, input, platform) ||
        keybindingMatchesInput(binding, shifted, platform)
    )
  })
}

// After resolving Zoom In, let a plugin keep the key it received before layout recovery.
export function hasDirectZoomInBinding(
  input: KeybindingInput,
  platform: NodeJS.Platform,
  overrides?: KeybindingOverrides
): boolean {
  return getEffectiveKeybindingsForAction('zoom.in', platform, overrides).some((binding) =>
    keybindingMatchesInput(binding, input, platform)
  )
}

function shiftedZoomInput(
  input: KeybindingInput,
  platform: NodeJS.Platform
): KeybindingInput | null {
  const mac = platform === 'darwin'
  if (
    !hasModifier(input, 'shift') ||
    hasModifier(input, 'meta') !== mac ||
    hasModifier(input, 'control') === mac ||
    hasModifier(input, 'alt') ||
    // Number and letter keys can still belong to an editor or extension even when Shift types '='.
    (input.code && !isPunctuationKeyToken(input.code)) ||
    (input.key !== '-' && input.key !== ';' && input.key !== '=') ||
    input.isComposing ||
    input.keyCode === 229 ||
    input.nativeEvent?.isComposing ||
    input.nativeEvent?.keyCode === 229 ||
    input.doubleTapModifier ||
    input.altGraph ||
    input.getModifierState?.('AltGraph')
  ) {
    return null
  }
  // Chromium reports the unshifted Command key on macOS (JIS '-' → '=' and ';' → '+').
  const chars = mac && input.code && getMacShortcutLayout()?.[input.code]
  let key: string = input.key
  if (chars && key === (chars.command ?? chars.unmodified)) {
    key = chars.commandShifted ?? (key === chars.unmodified ? chars.shifted : null) ?? key
  }
  return key === '=' || key === '+' ? { key, meta: mac, control: !mac, shift: true } : null
}

// Mac Option types letters (Polish Option+Z -> ż); only a chord the user set takes them from the text.
function macOptionTypesLetter(input: KeybindingInput, platform: NodeJS.Platform): boolean {
  return (
    getKeybindingPlatform(platform) === 'darwin' &&
    hasModifier(input, 'alt') &&
    !hasModifier(input, 'meta') &&
    !hasModifier(input, 'control') &&
    ACCENTED_LATIN_LETTER.test(input.key ?? '')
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
  const layoutKey = macOptionLayoutKeyToken(input, platform)
  if (layoutKey !== undefined) {
    const key = macOptionPositionKeyToken(input, layoutKey) ?? layoutKey
    return key !== null && DIGIT_INDEX_KEY_PATTERN.test(key) ? key : null
  }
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
