import type { KeybindingActionId, KeybindingInput, ModifierToken, ParsedKeybinding } from './types'
import {
  DIGIT_INDEX_KEY_PATTERN,
  getKeybindingPlatform,
  isDigitIndexActionId
} from './definitions-support'
import { hasModifier, parseKeybinding } from './parser'
import {
  keyTokenFromInput,
  logicalKeyTokenFromInput,
  physicalCodeKeyTokenFromInput,
  isPunctuationKeyToken
} from './input-key-identities'

export function platformModifiers(
  parsed: ParsedKeybinding,
  platform: NodeJS.Platform
): { meta: boolean; control: boolean; alt: boolean; shift: boolean } {
  const isMac = platform === 'darwin'
  return {
    meta: parsed.meta || (parsed.mod && isMac),
    control: parsed.control || (parsed.mod && !isMac),
    alt: parsed.alt,
    shift: parsed.shift
  }
}

// Why: '+' and '_' need Shift on US keyboards but not on others (German '+', AZERTY '_'), so Shift is how the layout spells them.
const SHIFT_AGNOSTIC_KEY_TOKENS = new Set(['Plus', 'Underscore'])

export function isShiftAgnosticKeyToken(key: string): boolean {
  return SHIFT_AGNOSTIC_KEY_TOKENS.has(key)
}

export function modifierStateMatches(
  parsed: ParsedKeybinding,
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  const expected = platformModifiers(parsed, platform)
  return (
    hasModifier(input, 'meta') === expected.meta &&
    hasModifier(input, 'control') === expected.control &&
    hasModifier(input, 'alt') === expected.alt &&
    (isShiftAgnosticKeyToken(parsed.key) || hasModifier(input, 'shift') === expected.shift)
  )
}

export function shouldUseSemanticPunctuation(
  parsed: ParsedKeybinding,
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  // Why: Windows/Linux expose AltGr as Ctrl+Alt; don't turn international text input into Ctrl/Mod+Alt punctuation shortcuts (#62241).
  if (
    getKeybindingPlatform(platform) !== 'darwin' &&
    (parsed.mod || parsed.control) &&
    parsed.alt &&
    hasModifier(input, 'control') &&
    hasModifier(input, 'alt') &&
    !hasModifier(input, 'meta')
  ) {
    const altGraphState = input.altGraph ?? input.getModifierState?.('AltGraph')
    if (altGraphState === true) {
      return false
    }
    const physicalKey = physicalCodeKeyTokenFromInput(input)
    if (
      !isPunctuationKeyToken(physicalKey) ||
      (altGraphState === undefined && physicalKey !== logicalKeyTokenFromInput(input))
    ) {
      return false
    }
  }
  return true
}

export function keyMatches(
  parsedKey: string,
  input: KeybindingInput,
  parsed: ParsedKeybinding,
  platform: NodeJS.Platform
): boolean {
  const key = keyTokenFromInput(input, platform)
  // Numpad +/- can also match their logical Plus/Minus bindings.
  const matches =
    key === parsedKey ||
    ((key === 'NumpadAdd' || key === 'NumpadSubtract') &&
      logicalKeyTokenFromInput(input) === parsedKey)
  return (
    matches &&
    (!isPunctuationKeyToken(parsedKey) || shouldUseSemanticPunctuation(parsed, input, platform))
  )
}

export function resolveModifierToken(
  modifier: ModifierToken,
  platform: NodeJS.Platform
): 'meta' | 'control' | 'alt' | 'shift' {
  switch (modifier) {
    case 'Mod':
      return platform === 'darwin' ? 'meta' : 'control'
    case 'Cmd':
      return 'meta'
    case 'Ctrl':
      return 'control'
    case 'Alt':
      return 'alt'
    case 'Shift':
      return 'shift'
  }
}

export function keybindingConflictIdentityForParsed(
  parsed: ParsedKeybinding,
  platform: NodeJS.Platform
): string {
  if (parsed.doubleTapModifier) {
    return `DoubleTap:${resolveModifierToken(parsed.doubleTapModifier, platform)}`
  }
  const modifiers = platformModifiers(parsed, platform)
  return [
    modifiers.meta ? 'Meta' : '',
    modifiers.control ? 'Control' : '',
    modifiers.alt ? 'Alt' : '',
    modifiers.shift && !isShiftAgnosticKeyToken(parsed.key) ? 'Shift' : '',
    parsed.key
  ].join('+')
}

export function getKeybindingConflictIdentity(binding: string, platform: NodeJS.Platform): string {
  const parsed = parseKeybinding(binding)
  return parsed ? keybindingConflictIdentityForParsed(parsed, platform) : binding
}

export function keybindingConflictIdentities(
  actionId: KeybindingActionId,
  binding: string,
  platform: NodeJS.Platform
): readonly string[] {
  const exact = getKeybindingConflictIdentity(binding, platform)
  if (!isDigitIndexActionId(actionId)) {
    return [exact]
  }
  const parsed = parseKeybinding(binding)
  if (!parsed || parsed.doubleTapModifier || !DIGIT_INDEX_KEY_PATTERN.test(parsed.key)) {
    return [exact]
  }
  return Array.from({ length: 9 }, (_, index) =>
    keybindingConflictIdentityForParsed({ ...parsed, key: String(index + 1) }, platform)
  )
}
