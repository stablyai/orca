const HOTKEY_MODIFIERS = new Set([
  'alt',
  'cmd',
  'cmdorctrl',
  'command',
  'commandorcontrol',
  'control',
  'ctrl',
  'meta',
  'option',
  'shift',
  'super',
  'win'
])

const HOTKEY_HINT =
  'Hotkey requires a modifier and one key, e.g. CmdOrCtrl+A. Use press-key for a single key.'
const PRESS_KEY_HINT =
  'Press-key accepts one key only, e.g. Return, Escape, Tab, or +. Use hotkey for modifier combinations.'
const CLICK_MODIFIERS_HINT =
  'Click modifiers accept modifier keys only, e.g. CmdOrCtrl or CmdOrCtrl+Shift.'

const MAX_KEY_SPEC_LENGTH = 256
// A key name is one token; ASCII whitespace only separates parts or is trimmed at the ends.
const INNER_ASCII_WHITESPACE = /[ \t\r\n]/
// Why: native helpers trim ASCII whitespace only, so control, format, and non-ASCII whitespace chars must not pass validation.
const DISALLOWED_KEY_WHITESPACE_OR_CONTROL = /(?!\t|\r|\n)[\p{Cc}\p{Cf}]|[^\S \t\r\n]/u

function isAsciiWhitespaceCode(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0d || code === 0x0a
}

function trimAsciiWhitespace(value: string): string {
  let start = 0
  let end = value.length
  while (start < end && isAsciiWhitespaceCode(value.charCodeAt(start))) {
    start += 1
  }
  while (end > start && isAsciiWhitespaceCode(value.charCodeAt(end - 1))) {
    end -= 1
  }
  return start === 0 && end === value.length ? value : value.slice(start, end)
}

export function splitComputerUseKeySpec(key: string): string[] | null {
  if (key.length > MAX_KEY_SPEC_LENGTH || DISALLOWED_KEY_WHITESPACE_OR_CONTROL.test(key)) {
    return null
  }
  const trimmed = trimAsciiWhitespace(key)
  if (trimmed.length === 0) {
    return null
  }
  if (trimmed === '+') {
    return ['+']
  }
  const rawParts = trimmed.split('+').map(trimAsciiWhitespace)
  // Why: a trailing "++" or "+ +" encodes a literal '+' key after the '+' chord separator.
  const parts =
    rawParts.length >= 3 && rawParts.at(-1) === '' && rawParts.at(-2) === ''
      ? [...rawParts.slice(0, -2), '+']
      : rawParts
  if (parts.some((part) => part.length === 0)) {
    return null
  }
  return parts
}

export function computerUseHotkeyValidationMessage(key: string): string | null {
  const parts = splitComputerUseKeySpec(key)
  if (!parts || parts.length < 2) {
    return HOTKEY_HINT
  }

  let keyPartCount = 0
  for (const part of parts) {
    if (!HOTKEY_MODIFIERS.has(normalizeHotkeyPart(part))) {
      if (INNER_ASCII_WHITESPACE.test(part)) {
        return HOTKEY_HINT
      }
      keyPartCount += 1
    }
  }

  if (keyPartCount !== 1) {
    return HOTKEY_HINT
  }

  return null
}

export function computerUsePressKeyValidationMessage(key: string): string | null {
  const parts = splitComputerUseKeySpec(key)
  if (!parts || parts.length !== 1) {
    return PRESS_KEY_HINT
  }
  return INNER_ASCII_WHITESPACE.test(parts[0]!) ? PRESS_KEY_HINT : null
}

export function computerUseClickModifiersValidationMessage(modifiers: string): string | null {
  if (
    modifiers.length > MAX_KEY_SPEC_LENGTH ||
    DISALLOWED_KEY_WHITESPACE_OR_CONTROL.test(modifiers)
  ) {
    return CLICK_MODIFIERS_HINT
  }
  const parts = modifiers.split('+').map(trimAsciiWhitespace)
  if (
    parts.length === 0 ||
    parts.length > 4 ||
    parts.some((part) => part.length === 0 || !HOTKEY_MODIFIERS.has(part.toLowerCase()))
  ) {
    return CLICK_MODIFIERS_HINT
  }
  return null
}

function normalizeHotkeyPart(part: string): string {
  return part.toLowerCase().replace(/[\s_-]/g, '')
}
