import { KEYBINDING_DEFINITIONS } from './definitions'
import { getActiveKeybindingsInContext } from './effective'
import { formatKeybindingChords } from './formatting'
import { keybindingMatchesInput } from './matching-input'
import { keybindingConflictIdentityForParsed } from './matching-key'
import { modifierFromKeyEvent } from './modifier-double-tap-detector'
import { canonicalizeParsedKeybinding, parseKeybindingSequence } from './parser'
import type {
  KeybindingActionId,
  KeybindingContext,
  KeybindingDefinition,
  KeybindingInput,
  KeybindingMatchOptions,
  KeybindingOverrides,
  ParsedKeybinding,
  ParsedKeybindingSequence
} from './types'

export type KeybindingSequenceEntry = {
  actionId: KeybindingActionId
  title: string
  binding: string
  chords: ParsedKeybindingSequence
  identities: readonly string[]
}

export type KeybindingSequenceNextHint =
  | {
      kind: 'action'
      chord: string
      formattedChord: string[]
      actionId: KeybindingActionId
      title: string
    }
  | {
      kind: 'prefix'
      chord: string
      formattedChord: string[]
      count: number
      sampleTitles: string[]
    }

export type KeybindingSequencePendingSnapshot = {
  prefixChords: readonly string[]
  formattedPrefix: readonly string[][]
  hints: readonly KeybindingSequenceNextHint[]
  /** True when pressing the 1-chord prefix again in a terminal sends that chord through to the PTY. */
  canPassthroughPrefix: boolean
}

export type KeybindingSequenceStepResult =
  | { type: 'pass' }
  | { type: 'ignore-modifier' }
  | { type: 'pending'; snapshot: KeybindingSequencePendingSnapshot }
  | { type: 'matched'; actionId: KeybindingActionId; binding: string }
  | { type: 'cancelled'; passthroughToTerminal: boolean }

function chordMatchesInput(
  chord: ParsedKeybinding,
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  return keybindingMatchesInput(canonicalizeParsedKeybinding(chord), input, platform)
}

function isBareEscapeInput(input: KeybindingInput): boolean {
  const key = input.key === 'Escape' || input.code === 'Escape'
  return (
    key &&
    !(input.meta ?? input.metaKey) &&
    !(input.control ?? input.ctrlKey) &&
    !(input.alt ?? input.altKey) &&
    !(input.shift ?? input.shiftKey)
  )
}

export function collectActiveKeybindingSequences(options: {
  platform: NodeJS.Platform
  overrides?: KeybindingOverrides
  matchOptions?: KeybindingMatchOptions
  definitions?: readonly KeybindingDefinition[]
  extraDefinitions?: readonly KeybindingDefinition[]
  resolveTitle?: (definition: KeybindingDefinition) => string
  isActionActive?: (actionId: KeybindingActionId) => boolean
}): KeybindingSequenceEntry[] {
  const {
    platform,
    overrides,
    matchOptions,
    definitions = KEYBINDING_DEFINITIONS,
    extraDefinitions,
    resolveTitle,
    isActionActive
  } = options
  const allDefinitions = extraDefinitions ? [...definitions, ...extraDefinitions] : definitions
  const entries: KeybindingSequenceEntry[] = []
  for (const definition of allDefinitions) {
    const bindings = getActiveKeybindingsInContext(definition, platform, overrides, matchOptions)
    for (const binding of bindings) {
      const chords = parseKeybindingSequence(binding)
      if (!chords || chords.length < 2) {
        continue
      }
      if (isActionActive && !isActionActive(definition.id)) {
        break
      }
      entries.push({
        actionId: definition.id,
        title: resolveTitle ? resolveTitle(definition) : definition.title,
        binding,
        chords,
        identities: chords.map((chord) => keybindingConflictIdentityForParsed(chord, platform))
      })
    }
  }
  return entries
}

function buildPendingSnapshot(
  prefixChords: readonly string[],
  prefixIdentities: readonly string[],
  matchingEntries: readonly KeybindingSequenceEntry[],
  platform: NodeJS.Platform,
  context: KeybindingContext
): KeybindingSequencePendingSnapshot {
  const stepIndex = prefixChords.length
  const nextGroups = new Map<
    string,
    {
      chord: string
      formattedChord: string[]
      action?: { actionId: KeybindingActionId; title: string }
      continuations: KeybindingSequenceEntry[]
    }
  >()

  for (const entry of matchingEntries) {
    const nextChord = entry.chords[stepIndex]
    const nextIdentity = entry.identities[stepIndex]
    if (!nextChord || !nextIdentity) {
      continue
    }
    const canonicalChord = canonicalizeParsedKeybinding(nextChord)
    const group = nextGroups.get(nextIdentity) ?? {
      chord: canonicalChord,
      formattedChord: formatKeybindingChords(canonicalChord, platform)[0] ?? [canonicalChord],
      continuations: []
    }
    if (entry.chords.length === stepIndex + 1) {
      group.action ??= { actionId: entry.actionId, title: entry.title }
    } else {
      group.continuations.push(entry)
    }
    nextGroups.set(nextIdentity, group)
  }

  const hints: KeybindingSequenceNextHint[] = []
  for (const group of nextGroups.values()) {
    if (group.action) {
      hints.push({
        kind: 'action',
        chord: group.chord,
        formattedChord: group.formattedChord,
        actionId: group.action.actionId,
        title: group.action.title
      })
    } else if (group.continuations.length > 0) {
      hints.push({
        kind: 'prefix',
        chord: group.chord,
        formattedChord: group.formattedChord,
        count: group.continuations.length,
        sampleTitles: group.continuations.slice(0, 3).map((item) => item.title)
      })
    }
  }

  hints.sort((left, right) => left.chord.localeCompare(right.chord))

  const canPassthroughPrefix =
    context === 'terminal' && prefixIdentities.length === 1 && !nextGroups.has(prefixIdentities[0]!)

  return {
    prefixChords,
    formattedPrefix: prefixChords.map(
      (chord) => formatKeybindingChords(chord, platform)[0] ?? [chord]
    ),
    hints,
    canPassthroughPrefix
  }
}

type PendingSequenceState = {
  prefixChords: string[]
  prefixIdentities: string[]
  candidates: readonly KeybindingSequenceEntry[]
  firstChord: ParsedKeybinding
  context: KeybindingContext
}

/** Tracks multi-key sequence state across keydowns without any DOM or Electron dependencies. */
export class KeybindingSequenceMatcher {
  private pending: PendingSequenceState | null = null

  isPending(): boolean {
    return this.pending !== null
  }

  reset(): boolean {
    if (!this.pending) {
      return false
    }
    this.pending = null
    return true
  }

  step(
    input: KeybindingInput,
    entries: readonly KeybindingSequenceEntry[],
    platform: NodeJS.Platform,
    context: KeybindingContext
  ): KeybindingSequenceStepResult {
    if (input.doubleTapModifier !== undefined) {
      if (this.pending) {
        this.pending = null
        return { type: 'cancelled', passthroughToTerminal: false }
      }
      return { type: 'pass' }
    }

    // Pressing a bare modifier while waiting for the next chord must not cancel the sequence.
    if (modifierFromKeyEvent(input.code, input.key) !== null) {
      return this.pending ? { type: 'ignore-modifier' } : { type: 'pass' }
    }

    if (this.pending) {
      if (isBareEscapeInput(input)) {
        this.pending = null
        return { type: 'cancelled', passthroughToTerminal: false }
      }
      const {
        prefixChords,
        prefixIdentities,
        candidates,
        firstChord,
        context: pendingContext
      } = this.pending
      const stepIndex = prefixChords.length
      const matching = entries.filter(
        (entry) =>
          candidates.some(
            (candidate) =>
              candidate.actionId === entry.actionId && candidate.binding === entry.binding
          ) && chordMatchesInput(entry.chords[stepIndex]!, input, platform)
      )

      if (matching.length === 0) {
        // Repeating the 1-chord prefix in a terminal passes that chord straight to the PTY.
        const passthroughToTerminal =
          pendingContext === 'terminal' &&
          prefixIdentities.length === 1 &&
          chordMatchesInput(firstChord, input, platform)
        this.pending = null
        return { type: 'cancelled', passthroughToTerminal }
      }

      const exact = matching.find((entry) => entry.chords.length === stepIndex + 1)
      if (exact) {
        this.pending = null
        return { type: 'matched', actionId: exact.actionId, binding: exact.binding }
      }

      const nextChord = matching[0]!.chords[stepIndex]!
      const nextCanonical = canonicalizeParsedKeybinding(nextChord)
      const nextIdentity = matching[0]!.identities[stepIndex]!
      const nextPrefixChords = [...prefixChords, nextCanonical]
      const nextPrefixIdentities = [...prefixIdentities, nextIdentity]
      this.pending = {
        prefixChords: nextPrefixChords,
        prefixIdentities: nextPrefixIdentities,
        candidates: matching,
        firstChord,
        context: pendingContext
      }
      return {
        type: 'pending',
        snapshot: buildPendingSnapshot(
          nextPrefixChords,
          nextPrefixIdentities,
          matching,
          platform,
          pendingContext
        )
      }
    }

    if (entries.length === 0) {
      return { type: 'pass' }
    }

    const matching = entries.filter((entry) => chordMatchesInput(entry.chords[0]!, input, platform))
    if (matching.length === 0) {
      return { type: 'pass' }
    }

    const firstChord = matching[0]!.chords[0]!
    const firstCanonical = canonicalizeParsedKeybinding(firstChord)
    const firstIdentity = matching[0]!.identities[0]!
    this.pending = {
      prefixChords: [firstCanonical],
      prefixIdentities: [firstIdentity],
      candidates: matching,
      firstChord,
      context
    }
    return {
      type: 'pending',
      snapshot: buildPendingSnapshot([firstCanonical], [firstIdentity], matching, platform, context)
    }
  }
}
