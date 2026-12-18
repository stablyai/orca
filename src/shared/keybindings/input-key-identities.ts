import type { KeybindingInput } from './types'
import { getKeybindingPlatform } from './definitions-support'
import { resolveKeyboardLayoutKeyMap, type KeyboardLayoutKeyMap } from './keyboard-layout-snapshot'
import { hasModifier, normalizeKeyToken } from './parser'

const MODIFIER_KEYS = new Set([
  'Alt',
  'AltGraph',
  'Control',
  'Meta',
  'Shift',
  'OS',
  'Fn',
  'FnLock',
  'Hyper',
  'Super',
  'Symbol',
  'SymbolLock'
])

export const PUNCTUATION_KEY_TOKENS = new Set([
  'BracketLeft',
  'BracketRight',
  'Minus',
  'Underscore',
  'Equal',
  'Plus',
  'Comma',
  'Period',
  'Slash',
  'Backslash',
  'Semicolon',
  'Quote',
  'Backquote'
])

export function isPunctuationKeyToken(token: string | null): token is string {
  return token !== null && PUNCTUATION_KEY_TOKENS.has(token)
}

const PHYSICAL_CODE_FALLBACK_KEYS = new Set(['', 'Dead', 'Unidentified'])

const SHIFTED_PUNCTUATION_KEY_TOKENS: Record<string, string> = {
  '<': 'Comma',
  '>': 'Period',
  '?': 'Slash',
  '|': 'Backslash',
  ':': 'Semicolon',
  '"': 'Quote',
  '~': 'Backquote'
}

export function logicalKeyTokenFromInput(input: KeybindingInput): string | null {
  const key = input.key ?? ''
  if (MODIFIER_KEYS.has(key)) {
    return null
  }
  const normalizedKey = normalizeKeyToken(key)
  if (normalizedKey) {
    return normalizedKey
  }
  if (hasModifier(input, 'shift')) {
    return SHIFTED_PUNCTUATION_KEY_TOKENS[key] ?? null
  }
  return null
}

export function canUsePhysicalCodeFallback(input: KeybindingInput): boolean {
  // Prefer real logical keys for layout-aware shortcuts; physical code is fallback only when the produced key is unavailable.
  return PHYSICAL_CODE_FALLBACK_KEYS.has(input.key ?? '')
}

export function isLatinShortcutKey(key: string): boolean {
  // Non-Latin characters such as с/π cannot name Latin shortcuts; physical fallback is safe for A–Z/0–9 remaps.
  if (key.length !== 1) {
    return false
  }
  const upper = key.toUpperCase()
  return (upper >= 'A' && upper <= 'Z') || (key >= '0' && key <= '9')
}

export function shouldUseNonLatinShortcutPhysicalFallback(
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  // Non-Latin logical letters break Ctrl/Meta/Alt shortcuts on Windows/Linux; use physical fallback (#6274).
  if (getKeybindingPlatform(platform) === 'darwin') {
    return false
  }
  if (!isWindowsLinuxShortcutChord(input)) {
    return false
  }
  if (logicalKeyTokenFromInput(input) !== null) {
    return false
  }
  const key = input.key ?? ''
  return key !== '' && !MODIFIER_KEYS.has(key) && !isLatinShortcutKey(key)
}

export function shouldUseImeProcessChordPhysicalFallback(
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  // IME-marked text reports Process; modifier chords still need physical matching (#28159).
  if (input.key !== 'Process') {
    return false
  }
  if (getKeybindingPlatform(platform) === 'darwin') {
    // Option alone composes text on macOS, so only Cmd/Ctrl chords qualify.
    return hasModifier(input, 'control') || hasModifier(input, 'meta')
  }
  return isWindowsLinuxShortcutChord(input)
}

function isWindowsLinuxShortcutChord(input: KeybindingInput): boolean {
  const control = hasModifier(input, 'control')
  const alt = hasModifier(input, 'alt')
  // AltGr surfaces as Ctrl+Alt on Windows/Linux; treat it as text, not a chord.
  return !(control && alt) && (control || alt || hasModifier(input, 'meta'))
}

function shouldUseMacShiftedDigitPhysicalFallback(
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  // macOS reports Cmd/Ctrl+Shift+digit as the shifted symbol (Cmd+Shift+2 -> @), which no key token names.
  return (
    getKeybindingPlatform(platform) === 'darwin' &&
    hasModifier(input, 'shift') &&
    (hasModifier(input, 'meta') || hasModifier(input, 'control')) &&
    /^Digit[0-9]$/.test(input.code ?? '') &&
    logicalKeyTokenFromInput(input) === null
  )
}

export function canFallBackToPhysicalCode(
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  return (
    canUsePhysicalCodeFallback(input) ||
    shouldUseNonLatinShortcutPhysicalFallback(input, platform) ||
    shouldUseImeProcessChordPhysicalFallback(input, platform) ||
    shouldUseMacShiftedDigitPhysicalFallback(input, platform)
  )
}

export function physicalCodeKeyTokenFromInput(input: KeybindingInput): string | null {
  const code = input.code ?? ''
  if (code.startsWith('Key') && code.length === 4) {
    return code.slice(3).toUpperCase()
  }
  if (code.startsWith('Digit') && code.length === 6) {
    return code.slice(5)
  }

  return normalizeKeyToken(code)
}

export function numpadCodeKeyTokenFromInput(input: KeybindingInput): string | null {
  const code = input.code ?? ''
  return code === 'NumpadAdd' || code === 'NumpadSubtract' ? normalizeKeyToken(code) : null
}

export function shouldUseMacOptionComposedCaptureFallback(
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  // Why: macOS Option+key reports composed characters (Option+C -> ç), so capturing Alt shortcuts needs the physical-code fallback.
  if (
    getKeybindingPlatform(platform) !== 'darwin' ||
    !hasModifier(input, 'alt') ||
    MODIFIER_KEYS.has(input.key ?? '')
  ) {
    return false
  }
  const physicalToken = physicalCodeKeyTokenFromInput(input)
  if (!physicalToken) {
    return false
  }
  return (
    (physicalToken.length === 1 && physicalToken >= 'A' && physicalToken <= 'Z') ||
    (physicalToken.length === 1 && physicalToken >= '0' && physicalToken <= '9') ||
    isPunctuationKeyToken(physicalToken)
  )
}

function normalizeSingleLayoutCharacter(value: string | null | undefined): string | null {
  if (!value) {
    return null
  }
  const codePoints = [...value]
  if (codePoints.length !== 1) {
    return null
  }
  const codePoint = value.codePointAt(0) as number
  return codePoint < 0x20 ? null : value
}

export function reconstructedMacShiftedKeyTokenFromInput(
  input: KeybindingInput,
  platform: NodeJS.Platform,
  keyboardLayout?: KeyboardLayoutKeyMap | null
): string | null {
  // Why: macOS Chromium reports Cmd+Shift+<key> from the unshifted char (JIS Cmd+Shift+- -> '-'); rebuild shifted tokens from the active layout (#72987).
  if (
    getKeybindingPlatform(platform) !== 'darwin' ||
    !hasModifier(input, 'meta') ||
    !hasModifier(input, 'shift') ||
    hasModifier(input, 'alt') ||
    hasModifier(input, 'control')
  ) {
    return null
  }
  const code = input.code
  const key = input.key
  if (!code || !key || MODIFIER_KEYS.has(key)) {
    return null
  }
  const chars = resolveKeyboardLayoutKeyMap(keyboardLayout)?.[code]
  if (!chars) {
    return null
  }
  const unmodified = normalizeSingleLayoutCharacter(chars.unmodified)
  const shifted = normalizeSingleLayoutCharacter(chars.shifted)
  if (
    !unmodified ||
    !shifted ||
    shifted.toLowerCase() === unmodified.toLowerCase() ||
    key !== unmodified
  ) {
    return null
  }
  return normalizeKeyToken(shifted)
}

export function keyTokenFromInput(
  input: KeybindingInput,
  platform: NodeJS.Platform
): string | null {
  const numpadKey = numpadCodeKeyTokenFromInput(input)
  if (numpadKey) {
    return numpadKey
  }
  const logicalKey = logicalKeyTokenFromInput(input)
  if (logicalKey) {
    return logicalKey
  }
  if (
    !canFallBackToPhysicalCode(input, platform) &&
    !shouldUseMacOptionComposedCaptureFallback(input, platform)
  ) {
    return null
  }
  return physicalCodeKeyTokenFromInput(input)
}
