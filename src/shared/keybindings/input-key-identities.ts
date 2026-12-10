import type { KeybindingInput } from './types'
import type { KeyboardLayoutKeyCharacters } from './keyboard-layout-snapshot'
import { getKeybindingPlatform } from './definitions-support'
import { hasModifier, normalizeKeyToken } from './parser'
import { getMacShortcutLayout } from './mac-shortcut-layout'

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

const UNRESOLVED_EVENT_KEYS = new Set(['', 'Dead', 'Unidentified'])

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
  return UNRESOLVED_EVENT_KEYS.has(input.key ?? '')
}

export function isLatinShortcutKey(key: string): boolean {
  // Non-Latin characters such as с/π/ı cannot name Latin shortcuts; physical fallback is safe for A–Z/0–9 remaps.
  return /^[A-Za-z0-9]$/.test(key)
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

function layoutCharacterKeyToken(character: string | null): string | null {
  return character && /^[ -~]$/.test(character) ? normalizeKeyToken(character) : null
}

function layoutEntryKeyToken(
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
  // Prefer the unshifted base token so Shift keeps key identity stable and avoids US shifted-symbol collisions (e.g. German ,/; vs .:/).
  const baseToken = layoutCharacterKeyToken(base)
  if (baseToken !== null) {
    return baseToken
  }
  return shift ? layoutCharacterKeyToken(shifted) : null
}

function isTokenClaimedByLayout(
  table: Record<string, KeyboardLayoutKeyCharacters>,
  excludedCode: string,
  token: string,
  command: boolean,
  shift: boolean
): boolean {
  for (const [code, characters] of Object.entries(table)) {
    if (code !== excludedCode && layoutEntryKeyToken(characters, command, shift) === token) {
      return true
    }
  }
  return false
}

export const MAC_SHORTCUT_LAYOUT_UNAVAILABLE = Symbol('macShortcutLayoutUnavailable')
const MAC_SHORTCUT_PHYSICAL_COLLISION = Symbol('macShortcutPhysicalCollision')

function isOptionPhysicalFallbackKey(token: string | null): token is string {
  return token !== null && (/^[A-Z0-9]$/.test(token) || isPunctuationKeyToken(token))
}

function layoutTokenForOptionComposition(
  input: KeybindingInput
): string | null | typeof MAC_SHORTCUT_LAYOUT_UNAVAILABLE | typeof MAC_SHORTCUT_PHYSICAL_COLLISION {
  const key = input.key ?? ''
  const isImeProcessChord =
    key === 'Process' && (hasModifier(input, 'control') || hasModifier(input, 'meta'))
  if (!input.code || (!UNRESOLVED_EVENT_KEYS.has(key) && !isImeProcessChord && !/^.$/u.test(key))) {
    return null
  }
  const layout = getMacShortcutLayout()
  if (layout === undefined) {
    return null
  }
  if (layout === null) {
    const physical = physicalCodeKeyTokenFromInput(input)
    const printable =
      isOptionPhysicalFallbackKey(physical) || physical === 'Space' || input.code.startsWith('Intl')
    return printable ? MAC_SHORTCUT_LAYOUT_UNAVAILABLE : null
  }
  const characters = layout[input.code]
  if (!characters) {
    return null
  }
  const command = hasModifier(input, 'meta')
  const shift = hasModifier(input, 'shift')
  const token = layoutEntryKeyToken(characters, command, shift)
  if (token !== null) {
    return token
  }
  const physical = physicalCodeKeyTokenFromInput(input)
  if (
    isOptionPhysicalFallbackKey(physical) &&
    isTokenClaimedByLayout(layout, input.code, physical, command, shift)
  ) {
    return MAC_SHORTCUT_PHYSICAL_COLLISION
  }
  return null
}

function physicalFallbackKeyToken(
  input: KeybindingInput,
  platform: NodeJS.Platform
): string | null {
  const physical = physicalCodeKeyTokenFromInput(input)
  if (
    platform === 'darwin' &&
    hasModifier(input, 'alt') &&
    input.key !== 'Process' &&
    !MODIFIER_KEYS.has(input.key ?? '') &&
    isOptionPhysicalFallbackKey(physical)
  ) {
    return physical
  }
  return canFallBackToPhysicalCode(input, platform) ? physical : null
}

export function keyTokenForRecording(
  input: KeybindingInput,
  platform: NodeJS.Platform
): string | null | typeof MAC_SHORTCUT_LAYOUT_UNAVAILABLE {
  const direct = numpadCodeKeyTokenFromInput(input) ?? logicalKeyTokenFromInput(input)
  if (direct !== null) {
    return direct
  }
  if (platform === 'darwin' && hasModifier(input, 'alt')) {
    const layoutKey = layoutTokenForOptionComposition(input)
    if (layoutKey === MAC_SHORTCUT_PHYSICAL_COLLISION) {
      return null
    }
    if (layoutKey !== null) {
      return layoutKey
    }
  }
  return physicalFallbackKeyToken(input, platform)
}

export function keyTokenFromInput(
  input: KeybindingInput,
  platform: NodeJS.Platform
): string | null {
  const key = keyTokenForRecording(input, platform)
  return key === MAC_SHORTCUT_LAYOUT_UNAVAILABLE ? null : key
}
