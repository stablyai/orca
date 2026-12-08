import type { KeybindingInput } from './types'
import { getKeybindingPlatform } from './definitions-support'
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
  // Non-Latin logical letters break Ctrl/Meta shortcuts on Windows/Linux; use physical fallback (#6274).
  if (getKeybindingPlatform(platform) === 'darwin') {
    return false
  }
  const hasPrimaryModifier = hasModifier(input, 'control') || hasModifier(input, 'meta')
  if (!hasPrimaryModifier) {
    return false
  }
  // AltGr surfaces as Ctrl+Alt on Windows/Linux; treat it as text, not a chord.
  if (hasModifier(input, 'control') && hasModifier(input, 'alt')) {
    return false
  }
  if (logicalKeyTokenFromInput(input) !== null) {
    return false
  }
  const key = input.key ?? ''
  return key !== '' && !MODIFIER_KEYS.has(key) && !isLatinShortcutKey(key)
}

export type ShortcutLetter =
  | 'a'
  | 'b'
  | 'c'
  | 'd'
  | 'e'
  | 'f'
  | 'g'
  | 'h'
  | 'i'
  | 'j'
  | 'k'
  | 'l'
  | 'm'
  | 'n'
  | 'o'
  | 'p'
  | 'q'
  | 'r'
  | 's'
  | 't'
  | 'u'
  | 'v'
  | 'w'
  | 'x'
  | 'y'
  | 'z'

/** Whether a hand-written chord's key is `letter`, recovered by physical key on non-Latin layouts. */
export function isShortcutLetterKey(
  input: KeybindingInput,
  letter: ShortcutLetter,
  platform: NodeJS.Platform,
  options: { caseSensitive?: boolean } = {}
): boolean {
  const key = options.caseSensitive ? input.key : input.key?.toLowerCase()
  // Russian Ctrl+V reports key 'м' with code KeyV, and Chromium still runs the chord on the physical key.
  return (
    key === letter ||
    (shouldUseNonLatinShortcutPhysicalFallback(input, platform) &&
      input.code === `Key${letter.toUpperCase()}`)
  )
}

export function shouldUseImeProcessChordPhysicalFallback(
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  // IME-marked text reports Process; modifier chords still need physical matching (#28159).
  if (input.key !== 'Process') {
    return false
  }
  const control = hasModifier(input, 'control')
  const alt = hasModifier(input, 'alt')
  if (getKeybindingPlatform(platform) === 'darwin') {
    // Option alone composes text on macOS, so only Cmd/Ctrl chords qualify.
    return control || hasModifier(input, 'meta')
  }
  // AltGr surfaces as Ctrl+Alt on Windows/Linux; treat it as text, not a chord.
  if (control && alt) {
    return false
  }
  return control || alt || hasModifier(input, 'meta')
}

export function canFallBackToPhysicalCode(
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  return (
    canUsePhysicalCodeFallback(input) ||
    shouldUseNonLatinShortcutPhysicalFallback(input, platform) ||
    shouldUseImeProcessChordPhysicalFallback(input, platform)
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
