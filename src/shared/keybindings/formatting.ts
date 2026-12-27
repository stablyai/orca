import type {
  FindKeybindingConflictOptions,
  KeybindingActionId,
  KeybindingConflict,
  KeybindingDefinition,
  KeybindingOverrides,
  ModifierToken,
  KeybindingScope,
  ParsedKeybinding
} from './types'
import {
  KEYBINDING_DEFINITIONS,
  getKeybindingDefinition,
  isDigitIndexActionId,
  isKeybindingActionId
} from './definitions'
import { parseKeybindingSequence } from './parser'
import {
  conflictIdentitiesOverlap,
  getKeybindingConflictIdentity,
  keybindingConflictIdentities,
  keybindingSequenceConflictIdentities
} from './matching-key'
import {
  getEffectiveKeybindingsForAction,
  getEffectiveKeybindingsForDefinition,
  getDefaultBindings,
  isDefaultKeybinding,
  keybindingConflictGroups,
  bindingsOverlap,
  keybindingMainProcessConflictGroups
} from './effective'
import { isDoubleTapBinding } from './normalization'

// Why: off macOS the Meta key is the Windows key or Linux's Super key; "Cmd" names neither.
export function formatMetaKey(platform: NodeJS.Platform): string {
  return platform === 'darwin' ? '⌘' : platform === 'win32' ? 'Win' : 'Super'
}

function formatModifierGlyph(modifier: ModifierToken, platform: NodeJS.Platform): string {
  const isMac = platform === 'darwin'
  switch (modifier) {
    case 'Mod':
      return isMac ? '⌘' : 'Ctrl'
    case 'Cmd':
      return formatMetaKey(platform)
    case 'Ctrl':
      return isMac ? '⌃' : 'Ctrl'
    case 'Alt':
      return isMac ? '⌥' : 'Alt'
    case 'Shift':
      return '⇧'
  }
}

function formatParsedChord(parsed: ParsedKeybinding, platform: NodeJS.Platform): string[] {
  const isMac = platform === 'darwin'
  if (parsed.doubleTapModifier) {
    const glyph = formatModifierGlyph(parsed.doubleTapModifier, platform)
    return [glyph, glyph]
  }
  const parts: string[] = []
  if (parsed.mod) {
    parts.push(isMac ? '⌘' : 'Ctrl')
  }
  if (parsed.meta) {
    parts.push(formatMetaKey(platform))
  }
  if (parsed.control) {
    parts.push(isMac ? '⌃' : 'Ctrl')
  }
  if (parsed.alt) {
    parts.push(isMac ? '⌥' : 'Alt')
  }
  if (parsed.shift) {
    parts.push('⇧')
  }
  parts.push(formatKeyToken(parsed.key, isMac))
  return parts
}

export function formatKeybindingChords(binding: string, platform: NodeJS.Platform): string[][] {
  const sequence = parseKeybindingSequence(binding)
  if (!sequence || sequence.length === 0) {
    return [[binding]]
  }
  return sequence.map((chord) => formatParsedChord(chord, platform))
}

export function formatKeybinding(binding: string, platform: NodeJS.Platform): string[] {
  const chords = formatKeybindingChords(binding, platform)
  if (chords.length === 1) {
    return chords[0]!
  }
  const chordSeparator = platform === 'darwin' ? '' : '+'
  return chords.map((chord) => chord.join(chordSeparator))
}

export function formatKeybindingList(
  bindings: readonly string[],
  platform: NodeJS.Platform
): string {
  if (bindings.length === 0) {
    return 'Unassigned'
  }
  return bindings
    .map((binding) => {
      const chords = formatKeybindingChords(binding, platform)
      if (chords.length > 1) {
        const chordSeparator = platform === 'darwin' ? '' : '+'
        return chords.map((chord) => chord.join(chordSeparator)).join(' ')
      }
      const separator = isDoubleTapBinding(binding) ? ' ' : platform === 'darwin' ? '' : '+'
      return chords[0]!.join(separator)
    })
    .join(', ')
}

export function formatKeybindingWriteConflict(
  conflict: KeybindingConflict,
  actionId: KeybindingActionId,
  platform: NodeJS.Platform
): string {
  const owners = conflict.actionIds
    .filter((id) => id !== actionId)
    .map((id) => getKeybindingDefinition(id)?.title ?? id)
  const binding = formatKeybindingList([conflict.binding], platform)
  return owners.length === 1
    ? `${binding} conflicts with another shortcut (${owners[0]}).`
    : `${binding} conflicts with other shortcuts (${owners.join(', ')}).`
}

export function findKeybindingActionsForBinding(
  binding: string,
  platform: NodeJS.Platform,
  overrides?: KeybindingOverrides,
  scopes: readonly KeybindingScope[] = ['global', 'tabs'],
  ignoredActionIds: readonly KeybindingActionId[] = []
): KeybindingActionId[] {
  const identity = getKeybindingConflictIdentity(binding, platform)
  const allowedScopes = new Set(scopes)
  return KEYBINDING_DEFINITIONS.filter(
    (definition) =>
      allowedScopes.has(definition.scope) &&
      !ignoredActionIds.includes(definition.id) &&
      getEffectiveKeybindingsForAction(definition.id, platform, overrides).some((candidate) =>
        keybindingConflictIdentities(definition.id, candidate, platform).some((candidateIdentity) =>
          conflictIdentitiesOverlap(candidateIdentity, identity)
        )
      )
  ).map((definition) => definition.id)
}

const KEY_TOKEN_LABELS: Record<string, string> = {
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Underscore: '_',
  Equal: '=',
  Plus: '+',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  NumpadAdd: 'Numpad +',
  NumpadSubtract: 'Numpad -',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Enter: 'Enter',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Tab: 'Tab',
  Escape: 'Esc',
  Space: 'Space'
}

const MAC_KEY_TOKEN_LABELS: Record<string, string> = { ...KEY_TOKEN_LABELS, Backspace: '⌫' }

function formatKeyToken(token: string, isMac: boolean): string {
  return (isMac ? MAC_KEY_TOKEN_LABELS : KEY_TOKEN_LABELS)[token] ?? token
}

export function findKeybindingConflicts(
  platform: NodeJS.Platform,
  overrides?: KeybindingOverrides,
  options: FindKeybindingConflictOptions = {}
): KeybindingConflict[] {
  return findKeybindingConflictsForDefinitions(KEYBINDING_DEFINITIONS, platform, overrides, options)
}

export function findKeybindingConflictsForDefinitions(
  definitions: readonly KeybindingDefinition[],
  platform: NodeJS.Platform,
  overrides?: KeybindingOverrides,
  options: FindKeybindingConflictOptions = {}
): KeybindingConflict[] {
  const byId = new Map(definitions.map((definition) => [definition.id, definition]))
  const owners = new Map<string, { binding: string; actionIds: Set<KeybindingActionId> }>()
  // Track strict prefixes of sequences so a chord/sub-sequence cannot also be a complete binding in the same group.
  const sequencePrefixOwners = new Map<string, Set<KeybindingActionId>>()
  const ignoredActionIds = new Set(options.ignoredActionIds ?? [])
  const customizedActions = new Set(
    Object.keys(overrides ?? {}).filter(
      (actionId): actionId is KeybindingActionId =>
        isKeybindingActionId(actionId) && !ignoredActionIds.has(actionId)
    )
  )
  for (const actionId of options.relevantActionIds ?? []) {
    if (!ignoredActionIds.has(actionId)) {
      customizedActions.add(actionId)
    }
  }
  const scopes = new Set(definitions.map((definition) => definition.scope))
  for (const definition of definitions) {
    if (ignoredActionIds.has(definition.id)) {
      continue
    }
    for (const binding of getEffectiveKeybindingsForDefinition(
      definition,
      platform,
      overrides,
      definitions
    )) {
      const groups = options.includeMainProcessInterception
        ? keybindingMainProcessConflictGroups(definition, scopes)
        : new Set(keybindingConflictGroups(definition))
      const sequenceIdentities = keybindingSequenceConflictIdentities(binding, platform)
      const strictPrefixes: string[] = []
      if (sequenceIdentities && sequenceIdentities.length > 1) {
        for (let len = 1; len < sequenceIdentities.length; len++) {
          strictPrefixes.push(sequenceIdentities.slice(0, len).join(' '))
        }
      }
      for (const group of groups) {
        for (const identity of keybindingConflictIdentities(definition.id, binding, platform)) {
          const conflictKey = `${group}\u0000${identity}`
          const current = owners.get(conflictKey) ?? { binding, actionIds: new Set() }
          if (
            !isDigitIndexActionId(definition.id) &&
            Array.from(current.actionIds).some((actionId) => isDigitIndexActionId(actionId))
          ) {
            current.binding = binding
          }
          current.actionIds.add(definition.id)
          owners.set(conflictKey, current)
        }
        for (const prefix of strictPrefixes) {
          const prefixKey = `${group}\u0000${prefix}`
          const set = sequencePrefixOwners.get(prefixKey) ?? new Set()
          set.add(definition.id)
          sequencePrefixOwners.set(prefixKey, set)
        }
      }
    }
  }

  const conflictCandidates: { binding: string; actionIds: Set<KeybindingActionId> }[] = Array.from(
    owners.values()
  )

  // Keep each complete-binding-to-sequence prefix collision separate so sibling sequences
  // sharing a prefix (e.g. `Ctrl+K N` and `Ctrl+K R` against default `Ctrl+K`) are not treated as rivals.
  for (const [prefixKey, sequenceActionIds] of sequencePrefixOwners) {
    const completeOwner = owners.get(prefixKey)
    if (!completeOwner) {
      continue
    }
    for (const sequenceActionId of sequenceActionIds) {
      const pair = new Set<KeybindingActionId>(completeOwner.actionIds)
      pair.add(sequenceActionId)
      conflictCandidates.push({ binding: completeOwner.binding, actionIds: pair })
    }
  }

  const seenConflictKeys = new Set<string>()
  return conflictCandidates
    .filter(
      ({ actionIds }) =>
        actionIds.size > 1 &&
        // Why: the two digit ranges may share a modifier on purpose (see tab.selectByIndex's definition).
        !(
          options.includeMainProcessInterception &&
          Array.from(actionIds).every(isDigitIndexActionId)
        ) &&
        setIntersects(actionIds, customizedActions)
    )
    .map(({ binding, actionIds }) => ({
      binding,
      actionIds: Array.from(actionIds).filter((id) => {
        const definition = byId.get(id)
        return (
          !definition?.implicitDefaultYields ||
          // Why: an override can carry the action's own default, which still shares that chord on purpose.
          !getDefaultBindings(definition, platform).some((ownDefault) =>
            bindingsOverlap(definition, binding, definition, ownDefault, platform)
          ) ||
          !Array.from(actionIds).every((otherId) => {
            const other = byId.get(otherId)
            return otherId === id || (other && isDefaultKeybinding(other, binding, platform))
          })
        )
      })
    }))
    .filter((conflict) => {
      if (conflict.actionIds.length < 2) {
        return false
      }
      const key = `${conflict.binding}\u0000${conflict.actionIds.join('\u0000')}`
      if (seenConflictKeys.has(key)) {
        return false
      }
      seenConflictKeys.add(key)
      return true
    })
}

function setIntersects<T>(left: ReadonlySet<T>, right: ReadonlySet<T>): boolean {
  for (const value of left) {
    if (right.has(value)) {
      return true
    }
  }
  return false
}
