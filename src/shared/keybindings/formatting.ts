import type {
  FindKeybindingConflictOptions,
  KeybindingActionId,
  KeybindingConflict,
  KeybindingDefinition,
  KeybindingOverrides,
  ModifierToken,
  KeybindingScope
} from './types'
import {
  KEYBINDING_DEFINITIONS,
  getKeybindingDefinition,
  isDigitIndexActionId,
  isKeybindingActionId
} from './definitions'
import { parseKeybinding } from './parser'
import { getKeybindingConflictIdentity, keybindingConflictIdentities } from './matching-key'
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

export function formatKeybinding(binding: string, platform: NodeJS.Platform): string[] {
  const parsed = parseKeybinding(binding)
  if (!parsed) {
    return [binding]
  }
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

export function formatKeybindingList(
  bindings: readonly string[],
  platform: NodeJS.Platform
): string {
  if (bindings.length === 0) {
    return 'Unassigned'
  }
  return bindings
    .map((binding) => {
      const separator = isDoubleTapBinding(binding) ? ' ' : platform === 'darwin' ? '' : '+'
      return formatKeybinding(binding, platform).join(separator)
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
        keybindingConflictIdentities(definition.id, candidate, platform).includes(identity)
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

// handleTerminalWorkspaceKeyDown runs these toggles after the listed tab chords but before the rest.
const WORKSPACE_EDITOR_TOGGLES = new Set<KeybindingActionId>([
  'editor.toggleWordWrap',
  'editor.toggleChangesView'
])
const TAB_ACTIONS_BEFORE_EDITOR_TOGGLES = new Set<KeybindingActionId>([
  'tab.newTerminal',
  'tab.newBrowser',
  'tab.newBrowserSplitRight',
  'tab.reopenClosed'
])
// These can leave the chord to the editor, e.g. with the mobile emulator off.
const TAB_ACTIONS_SHARING_EDITOR_CHORDS = new Set<KeybindingActionId>([
  'tab.rename',
  'tab.openMarkdown',
  'tab.newSimulator'
])

/** Workspace tab chords are captured before a focused editor sees the event. */
function workspaceCaptureConflictGroups({ id, scope }: KeybindingDefinition): string[] {
  if (scope === 'editor') {
    return WORKSPACE_EDITOR_TOGGLES.has(id)
      ? ['before-editor-toggles']
      : ['before-editor-toggles', 'after-editor-toggles']
  }
  if (scope !== 'tabs' || TAB_ACTIONS_SHARING_EDITOR_CHORDS.has(id)) {
    return []
  }
  return TAB_ACTIONS_BEFORE_EDITOR_TOGGLES.has(id) || id.startsWith('tab.newAgent')
    ? ['before-editor-toggles']
    : ['after-editor-toggles']
}

export function findKeybindingConflictsForDefinitions(
  definitions: readonly KeybindingDefinition[],
  platform: NodeJS.Platform,
  overrides?: KeybindingOverrides,
  options: FindKeybindingConflictOptions = {}
): KeybindingConflict[] {
  const byId = new Map(definitions.map((definition) => [definition.id, definition]))
  const owners = new Map<string, { binding: string; actionIds: Set<KeybindingActionId> }>()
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
      if (
        options.includeWorkspaceCapture &&
        (definition.scope !== 'editor' || !isDefaultKeybinding(definition, binding, platform))
      ) {
        workspaceCaptureConflictGroups(definition).forEach((group) => groups.add(group))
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
      }
    }
  }

  const seenConflictKeys = new Set<string>()
  return Array.from(owners.values())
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
          !definition ||
          (!definition.implicitDefaultYields && definition.id !== 'editor.findPrevious') ||
          // An edit can retain a shared default such as Shift+Cmd+G for Find Previous and Source Control.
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
