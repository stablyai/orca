import type { KeybindingActionId, KeybindingInput, ModifierToken, ParsedKeybinding } from './types'
import {
  DIGIT_INDEX_KEY_PATTERN,
  getKeybindingPlatform,
  isDigitIndexActionId
} from './definitions-support'
import { hasModifier, parseKeybinding, parseKeybindingSequence } from './parser'
import {
  accentedLetterFromInput,
  canFallBackToPhysicalCode,
  logicalKeyTokenFromInput,
  physicalCodeKeyTokenFromInput,
  numpadCodeKeyTokenFromInput,
  shouldUseMacOptionComposedCaptureFallback,
  isPunctuationKeyToken,
  isWindowsAltCodeDigit,
  keyStandsInForKeycap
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

export function shouldUseMacOptionLetterPhysicalFallback(
  parsed: ParsedKeybinding,
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  // Why: macOS Option+letter reports composed characters (Option+A -> å), leaving no logical Latin key for Alt shortcuts.
  return (
    getKeybindingPlatform(platform) === 'darwin' &&
    parsed.alt &&
    hasModifier(input, 'alt') &&
    logicalKeyTokenFromInput(input) === null &&
    keyStandsInForKeycap(input.key ?? '')
  )
}

export function shouldUseMacOptionPunctuationPhysicalFallback(
  parsed: ParsedKeybinding,
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  // Why: macOS Option+punctuation reports composed dead-key values, leaving no logical bracket token for Alt shortcuts.
  return (
    getKeybindingPlatform(platform) === 'darwin' &&
    parsed.alt &&
    hasModifier(input, 'alt') &&
    logicalKeyTokenFromInput(input) === null &&
    keyStandsInForKeycap(input.key ?? '')
  )
}

export function letterKeyMatches(
  input: KeybindingInput,
  letter: string,
  parsed: ParsedKeybinding,
  platform: NodeJS.Platform
): boolean {
  const logicalKey = logicalKeyTokenFromInput(input)
  if (logicalKey && logicalKey.length === 1 && logicalKey >= 'A' && logicalKey <= 'Z') {
    return logicalKey === letter.toUpperCase()
  }
  return (
    (canFallBackToPhysicalCode(input, platform) ||
      shouldUseMacOptionLetterPhysicalFallback(parsed, input, platform)) &&
    input.code === `Key${letter.toUpperCase()}`
  )
}

export function digitKeyMatches(
  input: KeybindingInput,
  digit: string,
  platform: NodeJS.Platform
): boolean {
  const logicalKey = logicalKeyTokenFromInput(input)
  if (logicalKey && logicalKey.length === 1 && logicalKey >= '0' && logicalKey <= '9') {
    return logicalKey === digit && !isWindowsAltCodeDigit(input, platform)
  }
  // Range probes try all nine digits per keydown; reject other codes before the fallbacks, without building strings.
  const code = input.code ?? ''
  if (code.length !== 6 || !code.startsWith('Digit') || code[5] !== digit) {
    return false
  }
  return (
    canFallBackToPhysicalCode(input, platform) ||
    (logicalKey === null && shouldUseMacOptionComposedCaptureFallback(input, platform))
  )
}

export function semanticPunctuationKey(input: KeybindingInput): string | null {
  const logicalKey = logicalKeyTokenFromInput(input)
  return isPunctuationKeyToken(logicalKey) ? logicalKey : null
}

export function physicalPunctuationKey(input: KeybindingInput): string | null {
  const physicalKey = physicalCodeKeyTokenFromInput(input)
  return isPunctuationKeyToken(physicalKey) ? physicalKey : null
}

export function canMatchPunctuationChord(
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
    const physicalKey = physicalPunctuationKey(input)
    const semanticKey = semanticPunctuationKey(input)
    if (
      physicalKey === null ||
      (altGraphState === undefined && semanticKey !== null && physicalKey !== semanticKey)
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
  if (parsedKey.length === 1 && parsedKey >= 'A' && parsedKey <= 'Z') {
    return letterKeyMatches(input, parsedKey, parsed, platform)
  }
  if (parsedKey.length === 1 && parsedKey >= '0' && parsedKey <= '9') {
    return digitKeyMatches(input, parsedKey, platform)
  }
  // A–Z and 0–9 are handled above, so a one-character token is an accented letter.
  if (parsedKey.length === 1) {
    return accentedLetterFromInput(input, platform) === parsedKey
  }

  if (parsedKey === 'NumpadAdd' || parsedKey === 'NumpadSubtract') {
    return (
      numpadCodeKeyTokenFromInput(input) === parsedKey ||
      logicalKeyTokenFromInput(input) === parsedKey
    )
  }

  if (isPunctuationKeyToken(parsedKey)) {
    if (!canMatchPunctuationChord(parsed, input, platform)) {
      return false
    }
    // Why: shortcut labels name logical punctuation, but international layouts can report it from different physical codes.
    const semanticKey = semanticPunctuationKey(input)
    if (semanticKey !== null) {
      return semanticKey === parsedKey
    }
    return (
      (canFallBackToPhysicalCode(input, platform) ||
        shouldUseMacOptionPunctuationPhysicalFallback(parsed, input, platform)) &&
      physicalPunctuationKey(input) === parsedKey
    )
  }

  const logicalKey = logicalKeyTokenFromInput(input)
  if (logicalKey !== null) {
    return logicalKey === parsedKey
  }
  return (
    canFallBackToPhysicalCode(input, platform) && physicalCodeKeyTokenFromInput(input) === parsedKey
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
  platform: NodeJS.Platform,
  keyOverride?: string
): string {
  if (parsed.doubleTapModifier) {
    return `DoubleTap:${resolveModifierToken(parsed.doubleTapModifier, platform)}`
  }
  const key = keyOverride ?? parsed.key
  const modifiers = platformModifiers(parsed, platform)
  return `${modifiers.meta ? 'Meta' : ''}+${modifiers.control ? 'Control' : ''}+${modifiers.alt ? 'Alt' : ''}+${modifiers.shift && !isShiftAgnosticKeyToken(key) ? 'Shift' : ''}+${key}`
}

export function keybindingSequenceConflictIdentities(
  binding: string,
  platform: NodeJS.Platform
): readonly string[] | null {
  const sequence = parseKeybindingSequence(binding)
  if (!sequence || sequence.length === 0) {
    return null
  }
  return sequence.map((chord) => keybindingConflictIdentityForParsed(chord, platform))
}

export function getKeybindingConflictIdentity(binding: string, platform: NodeJS.Platform): string {
  const identities = keybindingSequenceConflictIdentities(binding, platform)
  return identities ? identities.join(' ') : binding
}

/** True when two conflict identities are equal or one is a strict chord-sequence prefix of the other. */
export function conflictIdentitiesOverlap(left: string, right: string): boolean {
  return left === right || left.startsWith(`${right} `) || right.startsWith(`${left} `)
}

const DIGIT_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const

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
  const results: string[] = []
  for (let index = 0; index < DIGIT_KEYS.length; index += 1) {
    results.push(keybindingConflictIdentityForParsed(parsed, platform, DIGIT_KEYS[index]))
  }
  return results
}
