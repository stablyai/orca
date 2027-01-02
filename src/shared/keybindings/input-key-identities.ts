import type { KeybindingInput } from './types'
import type { KeyboardLayoutKeyCharacters } from './keyboard-layout-snapshot'
import { getKeybindingPlatform } from './definitions-support'
import { accentedLetterKeyToken, hasModifier, normalizeKeyToken } from './parser'
import { getMacShortcutLayout } from './mac-shortcut-layout'

/** These keys stay with the message box even when a modifier is held. */
export function isTextEditingKey(key: string | undefined): boolean {
  return Boolean(
    key &&
    [
      'arrowleft',
      'arrowright',
      'arrowup',
      'arrowdown',
      'home',
      'end',
      'backspace',
      'delete'
    ].includes(key)
  )
}

export function isPrimaryEditingLetter(key: string | undefined, shift: boolean): boolean {
  const letters = shift ? ['a', 'c', 'v', 'x', 'z'] : ['a', 'c', 'v', 'x', 'z', 'y']
  return Boolean(key && letters.includes(key))
}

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

// Why: only a typed character or dead key stands in for its keycap; named keys such as Undo or ContextMenu are keys of their own.
export function keyStandsInForKeycap(key: string): boolean {
  return key === 'Dead' || [...key].length === 1
}

export function isLatinShortcutKey(key: string): boolean {
  // Non-Latin characters such as с/π cannot name Latin shortcuts; physical fallback is safe for A–Z/0–9 remaps.
  if (key.length !== 1) {
    return false
  }
  const upper = key.toUpperCase()
  return (upper >= 'A' && upper <= 'Z') || (key >= '0' && key <= '9')
}

// Letters and marks of non-Latin scripts (ㅡ, м, Thai ่, لا); accented Latin (ü, é) keeps its own key.
const NON_LATIN_LETTERS = /^(?:(?![\p{Script=Latin}\p{Script=Inherited}])[\p{L}\p{M}])+$/u
const PHYSICAL_LETTER_CODE = /^Key[A-Z]$/

function isMacNonLatinControlLetter(input: KeybindingInput): boolean {
  // macOS Ctrl keeps the input source's letter (Korean Ctrl+M -> ㅡ); Cmd reports Latin and Option composes text.
  const key = input.key ?? ''
  return (
    hasModifier(input, 'control') &&
    // ASCII keys resolve logically; skip the remaining checks on ordinary Ctrl chords.
    key.charCodeAt(0) > 0x7f &&
    !hasModifier(input, 'alt') &&
    !hasModifier(input, 'meta') &&
    input.isComposing !== true &&
    input.keyCode !== 229 &&
    input.nativeEvent?.isComposing !== true &&
    input.nativeEvent?.keyCode !== 229 &&
    PHYSICAL_LETTER_CODE.test(input.code ?? '') &&
    NON_LATIN_LETTERS.test(key)
  )
}

export function shouldUseNonLatinShortcutPhysicalFallback(
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  // Non-Latin logical letters break Ctrl/Meta/Alt shortcuts on Windows/Linux; use physical fallback (#6274).
  if (getKeybindingPlatform(platform) === 'darwin') {
    return isMacNonLatinControlLetter(input)
  }
  if (!isWindowsLinuxShortcutChord(input)) {
    return false
  }
  if (logicalKeyTokenFromInput(input) !== null) {
    return false
  }
  const key = input.key ?? ''
  return keyStandsInForKeycap(key) && !isLatinShortcutKey(key)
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
    !keyStandsInForKeycap(input.key ?? '')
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

function layoutCharacterKeyToken(character: string | null): string | null {
  return character && /^[ -~]$/.test(character) ? normalizeKeyToken(character) : null
}

function layoutKeyToken(
  characters: KeyboardLayoutKeyCharacters,
  command: boolean,
  shift: boolean
): string | null {
  const base = command ? characters.command : characters.unmodified
  const shifted = command ? characters.commandShifted : characters.shifted
  // AZERTY labels its number keys by the digit on the Shift layer.
  if (shifted && /^[0-9]$/.test(shifted) && !(base && /^[a-z0-9]$/i.test(base))) {
    return shifted
  }
  // The unshifted character names the key, so Shift never turns German , into the key labelled ;.
  return layoutCharacterKeyToken(base) ?? (shift ? layoutCharacterKeyToken(shifted) : null)
}

/** Whether any key on the active macOS layout is labelled with the token, on the layer the chord uses. */
function macLayoutHasKeyToken(token: string, input: KeybindingInput): boolean {
  const command = hasModifier(input, 'meta')
  const shift = hasModifier(input, 'shift')
  return Object.values(getMacShortcutLayout() ?? {}).some(
    (characters) => layoutKeyToken(characters, command, shift) === token
  )
}

/**
 * The key a macOS Option chord names on the active layout, for recording and matching alike.
 * Null when another key owns this one's US position; undefined when the layout cannot tell.
 */
export function macOptionLayoutKeyToken(
  input: KeybindingInput,
  platform: NodeJS.Platform
): string | null | undefined {
  if (getKeybindingPlatform(platform) !== 'darwin' || !hasModifier(input, 'alt')) {
    return undefined
  }
  const characters = getMacShortcutLayout()?.[input.code ?? '']
  if (!characters) {
    return undefined
  }
  const key = input.key ?? ''
  // Option+Shift+B types ı, whose uppercase is a plain I, so only ASCII names its own key.
  const composed =
    keyStandsInForKeycap(key) && (key > '~' || logicalKeyTokenFromInput(input) === null)
  if (
    !composed &&
    !canUsePhysicalCodeFallback(input) &&
    !shouldUseImeProcessChordPhysicalFallback(input, platform)
  ) {
    return undefined
  }
  const token = layoutKeyToken(characters, hasModifier(input, 'meta'), hasModifier(input, 'shift'))
  if (token !== null) {
    return token
  }
  const physical = physicalCodeKeyTokenFromInput(input)
  return physical !== null && macLayoutHasKeyToken(physical, input) ? null : undefined
}

/** The US position an Option chord keeps when its key is labelled with punctuation and no key carries the position's label. */
export function macOptionPositionKeyToken(
  input: KeybindingInput,
  layoutKey: string | null
): string | null {
  const physical = isPunctuationKeyToken(layoutKey) ? physicalCodeKeyTokenFromInput(input) : null
  return physical !== null && !macLayoutHasKeyToken(physical, input) ? physical : null
}

// Kept apart from logicalKeyTokenFromInput: Option and AltGr compose these letters as text (Option+A -> å).
export function accentedLetterFromInput(
  input: KeybindingInput,
  platform: NodeJS.Platform
): string | null {
  const composesText =
    hasModifier(input, 'alt') &&
    (getKeybindingPlatform(platform) === 'darwin' || hasModifier(input, 'control'))
  return composesText ? null : accentedLetterKeyToken(input.key ?? '')
}

function macAccentedLetterForCapture(
  input: KeybindingInput,
  platform: NodeJS.Platform
): string | null {
  // Windows/Linux already record these chords by physical key (Ctrl+Ö -> Semicolon); keep saved shortcuts stable.
  const isMacChord =
    getKeybindingPlatform(platform) === 'darwin' &&
    (hasModifier(input, 'meta') || hasModifier(input, 'control'))
  return isMacChord ? accentedLetterFromInput(input, platform) : null
}

// Windows types characters from keypad digits held under Alt (Alt+0233 -> é); keypad arrows (NumLock off) stay shortcuts.
export function isWindowsAltCodeDigit(input: KeybindingInput, platform: NodeJS.Platform): boolean {
  return (
    platform === 'win32' &&
    /^[0-9]$/.test(input.key ?? '') &&
    input.code?.startsWith('Numpad') === true &&
    hasModifier(input, 'alt') &&
    !hasModifier(input, 'control') &&
    !hasModifier(input, 'meta')
  )
}

export function keyTokenFromInput(
  input: KeybindingInput,
  platform: NodeJS.Platform
): string | null {
  const layoutKey = macOptionLayoutKeyToken(input, platform)
  if (layoutKey !== undefined) {
    // Why: the recorded name must conflict with the shortcuts this key also triggers by position.
    return macOptionPositionKeyToken(input, layoutKey) ?? layoutKey
  }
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
    return macAccentedLetterForCapture(input, platform)
  }
  return physicalCodeKeyTokenFromInput(input)
}
