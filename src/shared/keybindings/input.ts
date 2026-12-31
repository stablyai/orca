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
  fileEditorBindingError,
  normalizeKeybindingWithOptions,
  normalizeOptionsForAction
} from './normalization'
import { hasModifier } from './parser'
import { getKeybindingDefinition } from './definitions'
import { shortcutProducesText, textInputOwnsComposition } from './text-input-shortcut-policy'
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
  if (!result.ok) {
    return result
  }
  if (isDigitIndexActionId(actionId)) {
    return canonicalizeDigitIndexBinding(result.value)
  }
  const definition = getKeybindingDefinition(actionId)
  if (!definition?.fileEditorCommand) {
    return result
  }
  // Check the actual layout before the physical-key fallback loses the typed character.
  if (
    textInputOwnsComposition(input) ||
    input.keyCode === 229 ||
    input.nativeEvent?.isComposing ||
    input.nativeEvent?.keyCode === 229 ||
    (shortcutProducesText(input, platform) &&
      !definition.defaultBindings[getKeybindingPlatform(platform)].includes(result.value))
  ) {
    return keybindingValidationFailure('reservedEditorShortcut')
  }
  return fileEditorBindingError(actionId, [result.value], platform) ?? result
}
