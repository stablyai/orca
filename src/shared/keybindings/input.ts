import type {
  KeybindingActionId,
  KeybindingInput,
  KeybindingValidationResult,
  ModifierToken,
  NormalizeKeybindingOptions,
  PhysicalModifierToken
} from './types'
import { getKeybindingPlatform, isDigitIndexActionId } from './definitions-support'
import {
  canonicalizeDigitIndexBinding,
  normalizeKeybindingWithOptions,
  normalizeOptionsForAction
} from './normalization'
import { accentedLetterKeyToken, hasModifier } from './parser'
import { keybindingValidationFailure } from './keybinding-diagnostic-copy'

export * from './input-key-identities'
import { isWindowsAltCodeDigit, keyTokenFromInput } from './input-key-identities'

// Why: the platform primary modifier canonicalizes to Mod (Cmd on macOS / Ctrl elsewhere), mirroring normal capture.
export function canonicalDoubleTapToken(
  modifier: PhysicalModifierToken,
  platform: NodeJS.Platform
): ModifierToken {
  const isMac = platform === 'darwin'
  if (modifier === 'Cmd' && isMac) {
    return 'Mod'
  }
  if (modifier === 'Ctrl' && !isMac) {
    return 'Mod'
  }
  return modifier
}

export function keybindingFromInputWithOptions(
  input: KeybindingInput,
  platform: NodeJS.Platform,
  options: NormalizeKeybindingOptions = {}
): KeybindingValidationResult {
  if (input.doubleTapModifier) {
    return normalizeKeybindingWithOptions(
      `DoubleTap+${canonicalDoubleTapToken(input.doubleTapModifier, platform)}`,
      options
    )
  }
  const key = keyTokenFromInput(input, platform)
  if (!key) {
    return keybindingValidationFailure('modifierOnly')
  }

  const isMac = getKeybindingPlatform(platform) === 'darwin'
  const parts: string[] = []
  const meta = hasModifier(input, 'meta')
  const control = hasModifier(input, 'control')
  if (meta && control) {
    // Why: Mod cannot mix with Cmd or Ctrl, so a chord with both names each key.
    parts.push('Cmd', 'Ctrl')
  } else if (isMac ? meta : control) {
    parts.push('Mod')
  } else if (meta) {
    parts.push('Cmd')
  } else if (control) {
    parts.push('Ctrl')
  }
  if (hasModifier(input, 'alt')) {
    parts.push('Alt')
  }
  if (hasModifier(input, 'shift')) {
    parts.push('Shift')
  }
  parts.push(key)

  return normalizeKeybindingWithOptions(parts.join('+'), options)
}

export function keybindingFromInput(
  input: KeybindingInput,
  platform: NodeJS.Platform
): KeybindingValidationResult {
  return keybindingFromInputWithOptions(input, platform)
}

export function keybindingFromInputForAction(
  actionId: KeybindingActionId,
  input: KeybindingInput,
  platform: NodeJS.Platform
): KeybindingValidationResult {
  // Matching ignores Alt code digits, so a recorded one would never fire.
  if (isWindowsAltCodeDigit(input, platform)) {
    return keybindingValidationFailure(
      isDigitIndexActionId(actionId) ? 'digitKeyRequired' : 'invalidFormat'
    )
  }
  const result = keybindingFromInputWithOptions(
    input,
    platform,
    normalizeOptionsForAction(actionId)
  )
  if (!result.ok || !isDigitIndexActionId(actionId)) {
    return result
  }
  return canonicalizeDigitIndexBinding(result.value)
}

/** Captures a follow-up chord inside a multi-key sequence (bare and Shift-only keys are allowed). */
export function keybindingContinuationFromInput(
  input: KeybindingInput,
  platform: NodeJS.Platform
): KeybindingValidationResult {
  if (input.doubleTapModifier || isWindowsAltCodeDigit(input, platform)) {
    return keybindingValidationFailure('invalidFormat')
  }
  const meta = hasModifier(input, 'meta')
  const control = hasModifier(input, 'control')
  const alt = hasModifier(input, 'alt')
  const shift = hasModifier(input, 'shift')
  // Bare or Shift-only accented letters (e.g. é) are valid sequence continuations; keep Option/AltGr excluded.
  const key =
    keyTokenFromInput(input, platform) ??
    (!meta && !control && !alt ? accentedLetterKeyToken(input.key ?? '') : null)
  if (!key) {
    return keybindingValidationFailure('modifierOnly')
  }
  const isMac = getKeybindingPlatform(platform) === 'darwin'
  const parts: string[] = []
  if (meta && control) {
    parts.push('Cmd', 'Ctrl')
  } else if (isMac ? meta : control) {
    parts.push('Mod')
  } else if (meta) {
    parts.push('Cmd')
  } else if (control) {
    parts.push('Ctrl')
  }
  if (alt) {
    parts.push('Alt')
  }
  if (shift) {
    parts.push('Shift')
  }
  parts.push(key)
  // Validate as a continuation chord (step 2 after a dummy prefix) so bare keys and Esc reservation match file normalization.
  const validated = normalizeKeybindingWithOptions(`Mod+K ${parts.join('+')}`)
  if (!validated.ok) {
    return validated
  }
  const spaceIndex = validated.value.indexOf(' ')
  return {
    ok: true,
    value: spaceIndex === -1 ? validated.value : validated.value.slice(spaceIndex + 1)
  }
}
