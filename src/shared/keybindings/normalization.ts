import type {
  KeybindingActionId,
  KeybindingValidationResult,
  NormalizeKeybindingOptions,
  ParsedKeybinding
} from './types'
import { DEFINITIONS_BY_ID, DIGIT_INDEX_KEY_PATTERN, isDigitIndexActionId } from './definitions'
import {
  accentedLetterKeyToken,
  canonicalizeParsedKeybinding,
  canonicalizeParsedKeybindingSequence,
  endsWithPlusKey,
  isSafeBareKey,
  parseKeybinding,
  parseKeybindingSequence
} from './parser'
import { keybindingSequenceConflictIdentities } from './matching-key'
import { keybindingValidationFailure } from './keybinding-diagnostic-copy'
import { supportsKeybindingSequence } from './sequence-actions'

export const MAX_KEYBINDING_SEQUENCE_LENGTH = 6

function hasSelfPrefixConflict(bindings: readonly string[], platform?: NodeJS.Platform): boolean {
  if (bindings.length < 2) {
    return false
  }
  const sequences = bindings.map((binding) =>
    platform
      ? (keybindingSequenceConflictIdentities(binding, platform) ?? binding.split(' '))
      : binding.split(' ')
  )
  for (let i = 0; i < sequences.length; i++) {
    const left = sequences[i]!
    for (let j = i + 1; j < sequences.length; j++) {
      const right = sequences[j]!
      if (left.length === right.length) {
        continue
      }
      const shorter = left.length < right.length ? left : right
      const longer = left.length < right.length ? right : left
      if (shorter.every((chord, idx) => longer[idx] === chord)) {
        return true
      }
    }
  }
  return false
}

function validateSingleChord(
  parsed: ParsedKeybinding,
  options: NormalizeKeybindingOptions,
  isSequenceContinuation: boolean
): KeybindingValidationResult {
  if (parsed.mod && (parsed.meta || parsed.control)) {
    return keybindingValidationFailure('mixedModifiers')
  }
  if (parsed.doubleTapModifier) {
    return isSequenceContinuation
      ? keybindingValidationFailure('invalidFormat')
      : { ok: true, value: canonicalizeParsedKeybinding(parsed) }
  }
  // Such chords type text (macOS Option, AltGr), so matching never fires them.
  if (parsed.alt && (parsed.mod || parsed.control) && accentedLetterKeyToken(parsed.key)) {
    return keybindingValidationFailure('invalidFormat')
  }
  if (isSequenceContinuation) {
    if (
      parsed.key === 'Escape' &&
      !parsed.mod &&
      !parsed.meta &&
      !parsed.control &&
      !parsed.alt &&
      !parsed.shift
    ) {
      return keybindingValidationFailure('sequenceEscapeReserved')
    }
    return { ok: true, value: canonicalizeParsedKeybinding(parsed) }
  }
  const isShiftInsert = parsed.shift && parsed.key === 'Insert'
  const isBareAllowed = options.allowBareKeybindings === true && isSafeBareKey(parsed)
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

export function normalizeKeybindingWithOptions(
  binding: string,
  options: NormalizeKeybindingOptions = {}
): KeybindingValidationResult {
  const sequence = parseKeybindingSequence(binding)
  if (!sequence || sequence.length === 0) {
    return keybindingValidationFailure('invalidFormat')
  }
  if (sequence.length > MAX_KEYBINDING_SEQUENCE_LENGTH) {
    return keybindingValidationFailure('sequenceTooLong')
  }
  for (let index = 0; index < sequence.length; index++) {
    const chord = sequence[index]!
    if (sequence.length > 1 && chord.doubleTapModifier) {
      return keybindingValidationFailure('invalidFormat')
    }
    const result = validateSingleChord(chord, options, index > 0)
    if (!result.ok) {
      return result
    }
  }
  return { ok: true, value: canonicalizeParsedKeybindingSequence(sequence) }
}

export function normalizeKeybinding(binding: string): KeybindingValidationResult {
  return normalizeKeybindingWithOptions(binding)
}

export function isDoubleTapBinding(binding: string): boolean {
  return Boolean(parseKeybinding(binding)?.doubleTapModifier)
}

// A comma after a modifier completes the chord, even when more steps follow.
function splitKeybindingList(input: string): string[] {
  const pieces: string[] = []
  for (const piece of input.split(',')) {
    const previous = pieces.at(-1)
    if (
      previous !== undefined &&
      previous.trimEnd().endsWith('+') &&
      !endsWithPlusKey(previous) &&
      (piece.trim() === '' || (/^\s/.test(piece) && !parseKeybindingSequence(previous)))
    ) {
      pieces[pieces.length - 1] = `${previous},${piece}`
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
  if (hasSelfPrefixConflict(normalized, options.platform)) {
    return keybindingValidationFailure('selfPrefixConflict')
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
  if (hasSelfPrefixConflict(normalized, options.platform)) {
    return keybindingValidationFailure('selfPrefixConflict')
  }
  return normalized
}

export function normalizeOptionsForAction(
  actionId: KeybindingActionId
): NormalizeKeybindingOptions {
  const definition = DEFINITIONS_BY_ID.get(actionId)
  return {
    allowBareKeybindings: definition?.allowBareKeybindings === true,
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

function finalizeActionBindings(
  actionId: KeybindingActionId,
  result: KeybindingValidationResult | string[]
): KeybindingValidationResult | string[] {
  if (!Array.isArray(result)) {
    return result
  }
  if (!isDigitIndexActionId(actionId)) {
    return !supportsKeybindingSequence(actionId) && result.some((binding) => binding.includes(' '))
      ? keybindingValidationFailure('sequenceUnsupported')
      : result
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
  input: string,
  platform?: NodeJS.Platform
): KeybindingValidationResult | string[] {
  return finalizeActionBindings(
    actionId,
    normalizeKeybindingListWithOptions(input, { ...normalizeOptionsForAction(actionId), platform })
  )
}

export function normalizeKeybindingArrayForAction(
  actionId: KeybindingActionId,
  input: readonly string[],
  platform?: NodeJS.Platform
): KeybindingValidationResult | string[] {
  return finalizeActionBindings(
    actionId,
    normalizeKeybindingArrayWithOptions(input, { ...normalizeOptionsForAction(actionId), platform })
  )
}
