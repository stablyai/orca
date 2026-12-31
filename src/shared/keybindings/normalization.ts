import type {
  KeybindingActionId,
  KeybindingValidationResult,
  NormalizeKeybindingOptions
} from './types'
import { DEFINITIONS_BY_ID, DIGIT_INDEX_KEY_PATTERN, isDigitIndexActionId } from './definitions'
import {
  accentedLetterKeyToken,
  canonicalizeParsedKeybinding,
  endsWithPlusKey,
  isFunctionKeyToken,
  isSafeBareKey,
  parseKeybinding
} from './parser'
import { isPunctuationKeyToken } from './input-key-identities'
import { getKeybindingConflictIdentity } from './matching-key'
import { keybindingValidationFailure } from './keybinding-diagnostic-copy'

// Fixed macOS Edit and application accelerators have no remappable action in the registry.
const MAC_MENU_CHORDS = new Set(
  [
    'Mod+A',
    'Mod+C',
    'Mod+V',
    'Mod+X',
    'Mod+Z',
    'Mod+Shift+Z',
    'Mod+Q',
    'Mod+H',
    'Mod+Alt+H',
    'Mod+M',
    'Cmd+Ctrl+F',
    'Mod+Alt+I'
  ].map((binding) => getKeybindingConflictIdentity(binding, 'darwin'))
)

export function fileEditorBindingError(
  actionId: KeybindingActionId,
  bindings: readonly string[],
  platform: NodeJS.Platform
) {
  const definition = DEFINITIONS_BY_ID.get(actionId)
  if (platform !== 'darwin' || !definition?.fileEditorCommand) {
    return
  }
  for (const binding of bindings) {
    // Monaco handles its own Option+Shift+F even on layouts that produce a character.
    if (definition.defaultBindings.darwin.includes(binding)) {
      continue
    }
    const parsed = parseKeybinding(binding)
    if (
      MAC_MENU_CHORDS.has(getKeybindingConflictIdentity(binding, platform)) ||
      (parsed?.alt &&
        !parsed.mod &&
        !parsed.meta &&
        !parsed.control &&
        (parsed.key.length === 1 ||
          isPunctuationKeyToken(parsed.key) ||
          ['Space', 'NumpadAdd', 'NumpadSubtract'].includes(parsed.key)))
    ) {
      return keybindingValidationFailure('reservedEditorShortcut')
    }
  }
  return undefined
}

export function normalizeKeybindingWithOptions(
  binding: string,
  options: NormalizeKeybindingOptions = {}
): KeybindingValidationResult {
  const parsed = parseKeybinding(binding)
  if (!parsed) {
    return keybindingValidationFailure('invalidFormat')
  }
  if (parsed.mod && (parsed.meta || parsed.control)) {
    return keybindingValidationFailure('mixedModifiers')
  }
  const functionKeysOnly = options.allowBareKeybindings === 'function-keys'
  if (parsed.doubleTapModifier) {
    // Monaco receives keydowns, not the app's synthetic modifier taps.
    if (functionKeysOnly) {
      return keybindingValidationFailure('invalidFormat')
    }
    return { ok: true, value: canonicalizeParsedKeybinding(parsed) }
  }
  // Such chords type text (macOS Option, AltGr), so matching never fires them.
  if (parsed.alt && (parsed.mod || parsed.control) && accentedLetterKeyToken(parsed.key)) {
    return keybindingValidationFailure('invalidFormat')
  }
  const isShiftInsert = !functionKeysOnly && parsed.shift && parsed.key === 'Insert'
  const isBareAllowed = functionKeysOnly
    ? isFunctionKeyToken(parsed.key)
    : options.allowBareKeybindings === true && isSafeBareKey(parsed)
  const isShiftOnlyAllowed =
    options.allowShiftOnlyKeybindings === true &&
    parsed.shift &&
    !parsed.mod &&
    !parsed.meta &&
    !parsed.control &&
    !parsed.alt
  if (
    !parsed.mod &&
    !parsed.meta &&
    !parsed.control &&
    !parsed.alt &&
    !isShiftInsert &&
    !isBareAllowed &&
    !isShiftOnlyAllowed
  ) {
    return keybindingValidationFailure('modifierRequired')
  }
  return { ok: true, value: canonicalizeParsedKeybinding(parsed) }
}

export function normalizeKeybinding(binding: string): KeybindingValidationResult {
  return normalizeKeybindingWithOptions(binding)
}

export function isDoubleTapBinding(binding: string): boolean {
  return Boolean(parseKeybinding(binding)?.doubleTapModifier)
}

// `,` is both the list separator and the Comma key: `Mod+,` splits into `Mod+` and a blank piece, so rejoin them.
function splitKeybindingList(input: string): string[] {
  const pieces: string[] = []
  for (const piece of input.split(',')) {
    const previous = pieces.at(-1)
    if (
      previous !== undefined &&
      piece.trim() === '' &&
      previous.trimEnd().endsWith('+') &&
      !endsWithPlusKey(previous)
    ) {
      pieces[pieces.length - 1] = `${previous},`
      continue
    }
    pieces.push(piece)
  }
  return pieces
}

export function normalizeKeybindingListWithOptions(
  input: string,
  options: NormalizeKeybindingOptions = {}
): KeybindingValidationResult | string[] {
  const trimmed = input.trim()
  if (!trimmed) {
    return []
  }
  const normalized: string[] = []
  for (const piece of splitKeybindingList(trimmed)) {
    const result = normalizeKeybindingWithOptions(piece, options)
    if (!result.ok) {
      return result
    }
    if (!normalized.includes(result.value)) {
      normalized.push(result.value)
    }
  }
  return normalized
}

export function normalizeKeybindingArrayWithOptions(
  input: readonly string[],
  options: NormalizeKeybindingOptions = {}
): KeybindingValidationResult | string[] {
  const normalized: string[] = []
  for (const binding of input) {
    const piece = normalizeKeybindingListWithOptions(binding, options)
    if (!Array.isArray(piece)) {
      return piece
    }
    for (const normalizedBinding of piece) {
      if (!normalized.includes(normalizedBinding)) {
        normalized.push(normalizedBinding)
      }
    }
  }
  return normalized
}

export function normalizeOptionsForAction(
  actionId: KeybindingActionId
): NormalizeKeybindingOptions {
  const definition = DEFINITIONS_BY_ID.get(actionId)
  return {
    allowBareKeybindings: definition?.fileEditorCommand
      ? 'function-keys'
      : definition?.allowBareKeybindings === true,
    allowShiftOnlyKeybindings: definition?.allowShiftOnlyKeybindings === true
  }
}

// Why: rewrite a digit-index chord's key to 1 so display and conflict detection stay stable across the 1-9 range; reject any non 1-9 key.
export function canonicalizeDigitIndexBinding(binding: string): KeybindingValidationResult {
  const parsed = parseKeybinding(binding)
  if (!parsed || parsed.doubleTapModifier || !DIGIT_INDEX_KEY_PATTERN.test(parsed.key)) {
    return keybindingValidationFailure('digitKeyRequired')
  }
  return {
    ok: true,
    value: canonicalizeParsedKeybinding({
      mod: parsed.mod,
      meta: parsed.meta,
      control: parsed.control,
      alt: parsed.alt,
      shift: parsed.shift,
      key: '1',
      doubleTapModifier: undefined
    })
  }
}

export function finalizeDigitIndexBindings(
  actionId: KeybindingActionId,
  result: KeybindingValidationResult | string[]
): KeybindingValidationResult | string[] {
  if (!isDigitIndexActionId(actionId) || !Array.isArray(result)) {
    return result
  }
  const canonical: string[] = []
  for (const binding of result) {
    const normalized = canonicalizeDigitIndexBinding(binding)
    if (!normalized.ok) {
      return normalized
    }
    if (!canonical.includes(normalized.value)) {
      canonical.push(normalized.value)
    }
  }
  return canonical
}

export function normalizeKeybindingListForAction(
  actionId: KeybindingActionId,
  input: string
): KeybindingValidationResult | string[] {
  return finalizeDigitIndexBindings(
    actionId,
    normalizeKeybindingListWithOptions(input, normalizeOptionsForAction(actionId))
  )
}

export function normalizeKeybindingArrayForAction(
  actionId: KeybindingActionId,
  input: readonly string[]
): KeybindingValidationResult | string[] {
  return finalizeDigitIndexBindings(
    actionId,
    normalizeKeybindingArrayWithOptions(input, normalizeOptionsForAction(actionId))
  )
}
