import type { KeybindingInput, ModifierToken, ParsedKeybinding } from './types'

export function hasModifier(
  input: KeybindingInput,
  modifier: 'alt' | 'meta' | 'control' | 'shift'
): boolean {
  if (modifier === 'alt') {
    return Boolean(input.alt ?? input.altKey)
  }
  if (modifier === 'meta') {
    return Boolean(input.meta ?? input.metaKey)
  }
  if (modifier === 'control') {
    return Boolean(input.control ?? input.ctrlKey)
  }
  return Boolean(input.shift ?? input.shiftKey)
}

const SIMPLE_KEY_TOKENS = new Map<string, string>(
  Object.entries({
    '[': 'BracketLeft',
    ']': 'BracketRight',
    '{': 'BracketLeft',
    '}': 'BracketRight',
    '-': 'Minus',
    _: 'Underscore',
    '=': 'Equal',
    '+': 'Plus',
    ',': 'Comma',
    '.': 'Period',
    '/': 'Slash',
    '\\': 'Backslash',
    ';': 'Semicolon',
    "'": 'Quote',
    '`': 'Backquote',
    RETURN: 'Enter',
    ESC: 'Escape',
    SPACEBAR: 'Space',
    PGUP: 'PageUp',
    PGDN: 'PageDown',
    PLUS: 'Plus',
    MINUS: 'Minus',
    EQUAL: 'Equal',
    UNDERSCORE: 'Underscore',
    ARROWLEFT: 'ArrowLeft',
    LEFT: 'ArrowLeft',
    ARROWRIGHT: 'ArrowRight',
    RIGHT: 'ArrowRight',
    ARROWUP: 'ArrowUp',
    UP: 'ArrowUp',
    ARROWDOWN: 'ArrowDown',
    DOWN: 'ArrowDown',
    PAGEUP: 'PageUp',
    PAGEDOWN: 'PageDown',
    HOME: 'Home',
    END: 'End',
    BACKSPACE: 'Backspace',
    DELETE: 'Delete',
    DEL: 'Delete',
    INSERT: 'Insert',
    INS: 'Insert',
    ENTER: 'Enter',
    TAB: 'Tab',
    ESCAPE: 'Escape',
    SPACE: 'Space',
    BRACKETLEFT: 'BracketLeft',
    BRACKETRIGHT: 'BracketRight',
    NUMPADADD: 'NumpadAdd',
    NUMPADSUBTRACT: 'NumpadSubtract',
    ADD: 'NumpadAdd',
    SUBTRACT: 'NumpadSubtract',
    COMMA: 'Comma',
    PERIOD: 'Period',
    SLASH: 'Slash',
    BACKSLASH: 'Backslash',
    SEMICOLON: 'Semicolon',
    QUOTE: 'Quote',
    BACKQUOTE: 'Backquote'
  })
)

function isFunctionKeyToken(key: string): boolean {
  return /^F([1-9]|1[0-9]|2[0-4])$/.test(key)
}

export function normalizeKeyToken(token: string): string | null {
  if (token === ' ') {
    return 'Space'
  }
  const trimmed = token.trim()
  if (!trimmed) {
    return null
  }
  const upper = trimmed.toUpperCase()
  if (upper.length === 1 && upper >= 'A' && upper <= 'Z') {
    return upper
  }
  if (upper.length === 1 && upper >= '0' && upper <= '9') {
    return upper
  }
  // Function keys F1–F24 (event.key/event.code report them verbatim, e.g. F7).
  if (isFunctionKeyToken(upper)) {
    return upper
  }

  return SIMPLE_KEY_TOKENS.get(upper) ?? null
}

/** Key token for a Latin letter outside A–Z that some layouts give its own key (ö, é, ñ). */
export function accentedLetterKeyToken(token: string): string | null {
  const letter = token.trim().normalize('NFC')
  if (normalizeKeyToken(letter) || !/^(?=\p{L})\p{Script=Latin}$/u.test(letter)) {
    return null
  }
  const upper = letter.toUpperCase()
  // ß has no single-character uppercase.
  return upper.length === letter.length ? upper : letter
}

// Why: keybindings.json and the Shortcuts search box must accept the same modifier names.
export const MODIFIER_TOKEN_NAMES: ReadonlyMap<string, ModifierToken> = new Map([
  ['mod', 'Mod'],
  ['cmdorctrl', 'Mod'],
  ['commandorcontrol', 'Mod'],
  ['cmd', 'Cmd'],
  ['command', 'Cmd'],
  ['meta', 'Cmd'],
  ['⌘', 'Cmd'],
  ['ctrl', 'Ctrl'],
  ['control', 'Ctrl'],
  ['⌃', 'Ctrl'],
  ['alt', 'Alt'],
  ['option', 'Alt'],
  ['opt', 'Alt'],
  ['⌥', 'Alt'],
  ['shift', 'Shift'],
  ['⇧', 'Shift']
])

export function parseModifierToken(rawPart: string): ModifierToken | null {
  return MODIFIER_TOKEN_NAMES.get(rawPart.toLowerCase()) ?? null
}

export function applyModifierToken(parsed: ParsedKeybinding, modifier: ModifierToken): void {
  if (modifier === 'Mod') {
    parsed.mod = true
  } else if (modifier === 'Cmd') {
    parsed.meta = true
  } else if (modifier === 'Ctrl') {
    parsed.control = true
  } else if (modifier === 'Alt') {
    parsed.alt = true
  } else {
    parsed.shift = true
  }
}

export function emptyParsedKeybinding(): ParsedKeybinding {
  return { mod: false, meta: false, control: false, alt: false, shift: false, key: '' }
}

// Double-tap has no key, so use a separate parse path and defer modifier validation to normalize.
export function parseDoubleTapKeybinding(rawParts: string[]): ParsedKeybinding | null {
  const modifiers: ModifierToken[] = []
  let sawDoubleTap = false
  for (const rawPart of rawParts) {
    if (rawPart.toLowerCase() === 'doubletap') {
      if (sawDoubleTap) {
        return null
      }
      sawDoubleTap = true
      continue
    }
    const modifier = parseModifierToken(rawPart)
    if (!modifier) {
      return null
    }
    modifiers.push(modifier)
  }
  if (modifiers.length === 0) {
    return null
  }
  const parsed = emptyParsedKeybinding()
  for (const modifier of modifiers) {
    applyModifierToken(parsed, modifier)
  }
  // Retain conflicting flags so normalize can report the shared Mod/platform-specific error.
  if (parsed.mod && (parsed.meta || parsed.control)) {
    parsed.doubleTapModifier = 'Mod'
    return parsed
  }
  if (modifiers.length > 1) {
    return null
  }
  parsed.doubleTapModifier = modifiers[0]
  return parsed
}

// Definitions/user overrides form a small live set; cap retention for arbitrary caller-fed strings.
const PARSE_CACHE_LIMIT = 512
const parseCache = new Map<string, ParsedKeybinding | null>()

export function parseKeybinding(binding: string): ParsedKeybinding | null {
  if (parseCache.has(binding)) {
    return parseCache.get(binding) ?? null
  }
  const parsed = parseKeybindingUncached(binding)
  if (parseCache.size >= PARSE_CACHE_LIMIT) {
    parseCache.clear()
  }
  // Freeze shared entries against caller mutation; callers copy before edits.
  parseCache.set(binding, parsed ? Object.freeze(parsed) : null)
  return parsed
}

// `+` is both the separator and the Plus key: a trailing `+` right after a separator (`Mod++`) is the key.
export function endsWithPlusKey(binding: string): boolean {
  const trimmed = binding.trimEnd()
  if (!trimmed.endsWith('+')) {
    return false
  }
  const beforeKey = trimmed.slice(0, -1).trimEnd()
  return beforeKey === '' || beforeKey.endsWith('+')
}

function parseKeybindingUncached(binding: string): ParsedKeybinding | null {
  // Empty segments are ignored so hand-edited typos like `Mod++K` still load.
  const rawParts = binding
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)

  if (rawParts.some((part) => part.toLowerCase() === 'doubletap')) {
    return parseDoubleTapKeybinding(rawParts)
  }

  const parsed = emptyParsedKeybinding()
  for (const rawPart of rawParts) {
    const modifier = parseModifierToken(rawPart)
    if (modifier) {
      applyModifierToken(parsed, modifier)
      continue
    }
    if (parsed.key) {
      return null
    }
    const key = normalizeKeyToken(rawPart) ?? accentedLetterKeyToken(rawPart)
    if (!key) {
      return null
    }
    parsed.key = key
  }
  if (!parsed.key && endsWithPlusKey(binding)) {
    parsed.key = 'Plus'
  }

  return parsed.key ? parsed : null
}

export function canonicalizeParsedKeybinding(parsed: ParsedKeybinding): string {
  if (parsed.doubleTapModifier) {
    return `DoubleTap+${parsed.doubleTapModifier}`
  }
  const parts: string[] = []
  if (parsed.mod) {
    parts.push('Mod')
  }
  if (parsed.meta) {
    parts.push('Cmd')
  }
  if (parsed.control) {
    parts.push('Ctrl')
  }
  if (parsed.alt) {
    parts.push('Alt')
  }
  if (parsed.shift) {
    parts.push('Shift')
  }
  parts.push(parsed.key)
  return parts.join('+')
}

const SINGLE_CHARACTER_PUNCTUATION_KEYS = new Set([
  'BracketLeft',
  'BracketRight',
  'Minus',
  'Equal',
  'Comma',
  'Period',
  'Slash',
  'Backslash',
  'Semicolon',
  'Quote',
  'Backquote'
])

export function isSafeBareKey(parsed: ParsedKeybinding): boolean {
  if (parsed.mod || parsed.meta || parsed.control || parsed.alt) {
    return false
  }
  // Function keys produce no text, so they're safe bare or with Shift (Shift+letter stays unsafe).
  if (parsed.shift) {
    return isFunctionKeyToken(parsed.key)
  }
  return (
    isFunctionKeyToken(parsed.key) ||
    [
      'Backspace',
      'Delete',
      'Enter',
      'Escape',
      'Tab',
      'ArrowLeft',
      'ArrowRight',
      'ArrowUp',
      'ArrowDown',
      'PageUp',
      'PageDown'
    ].includes(parsed.key)
  )
}

export function isSafeSingleKey(parsed: ParsedKeybinding): boolean {
  if (parsed.mod || parsed.meta || parsed.control || parsed.alt || parsed.shift) {
    return isSafeBareKey(parsed)
  }
  if (isSafeBareKey(parsed)) {
    return true
  }
  return (
    (parsed.key.length === 1 &&
      ((parsed.key >= 'A' && parsed.key <= 'Z') || (parsed.key >= '0' && parsed.key <= '9'))) ||
    SINGLE_CHARACTER_PUNCTUATION_KEYS.has(parsed.key)
  )
}
