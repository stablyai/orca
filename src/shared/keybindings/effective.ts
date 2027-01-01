import type {
  KeybindingActionId,
  KeybindingDefinition,
  KeybindingMatchOptions,
  KeybindingOverrides,
  TerminalShortcutPolicy
} from './types'
import {
  DEFINITIONS_BY_ID,
  KEYBINDING_DEFINITIONS,
  getKeybindingPlatform,
  getLegacySearchBindings,
  isDigitIndexActionId,
  isKeybindingActionId
} from './definitions'
import { keybindingConflictIdentities } from './matching-key'
import {
  normalizeKeybindingWithOptions,
  normalizeOptionsForAction,
  canonicalizeDigitIndexBinding
} from './normalization'

const defaultBindingsCache = new WeakMap<
  readonly string[],
  {
    source: readonly string[]
    allowBareKeybindings: boolean
    allowShiftOnlyKeybindings: boolean
    normalized: readonly string[]
  }
>()

export function getDefaultBindings(
  definition: KeybindingDefinition,
  platform: NodeJS.Platform
): string[] {
  const bindings = definition.defaultBindings[getKeybindingPlatform(platform)]
  if (bindings.length === 0) {
    return []
  }
  const allowBareKeybindings = definition.allowBareKeybindings === true
  const allowShiftOnlyKeybindings = definition.allowShiftOnlyKeybindings === true
  const cached = defaultBindingsCache.get(bindings)
  if (
    cached &&
    cached.allowBareKeybindings === allowBareKeybindings &&
    cached.allowShiftOnlyKeybindings === allowShiftOnlyKeybindings &&
    cached.source.length === bindings.length &&
    bindings.every((binding, index) => binding === cached.source[index])
  ) {
    return cached.normalized.slice()
  }
  const normalized = bindings.map((binding) => {
    const result = normalizeKeybindingWithOptions(binding, {
      allowBareKeybindings,
      allowShiftOnlyKeybindings
    })
    return result.ok ? result.value : binding
  })
  defaultBindingsCache.set(bindings, {
    source: bindings.slice(),
    allowBareKeybindings,
    allowShiftOnlyKeybindings,
    normalized
  })
  return normalized.slice()
}

function getConfiguredBindings(
  actionId: KeybindingActionId,
  platform: NodeJS.Platform,
  overrides?: KeybindingOverrides,
  definition = DEFINITIONS_BY_ID.get(actionId)
): string[] {
  const override = overrides?.[actionId]
  if (Array.isArray(override)) {
    // Canonicalize hand-edited digit overrides to <mods>+1 so display/conflicts agree across the range.
    if (isDigitIndexActionId(actionId)) {
      const canonical: string[] = []
      for (const binding of override) {
        const normalized = canonicalizeDigitIndexBinding(binding)
        if (normalized.ok && !canonical.includes(normalized.value)) {
          canonical.push(normalized.value)
        }
      }
      return canonical
    }
    return override.flatMap((binding) => {
      const normalized = normalizeKeybindingWithOptions(
        binding,
        normalizeOptionsForAction(actionId)
      )
      return normalized.ok ? [normalized.value] : []
    })
  }
  return definition ? getDefaultBindings(definition, platform) : []
}

export function keybindingConflictGroups(definition: KeybindingDefinition): readonly string[] {
  return (
    definition.conflictGroups ?? [definition.conflictGroup ?? definition.scope, definition.scope]
  )
}

// Why: main consumes these before renderer handlers run, but a focused browser guest runs its own chords ahead of the after-browser ones.
export function keybindingMainProcessConflictGroups(
  definition: KeybindingDefinition,
  scopes: Iterable<string>
): Set<string> {
  const groups = new Set(keybindingConflictGroups(definition))
  if (isKeybindingInterceptedByMainProcess(definition)) {
    for (const scope of scopes) {
      if (scope !== 'browser' || isKeybindingInterceptedBeforeBrowserChords(definition)) {
        groups.add(scope)
      }
    }
  }
  return groups
}

function bindingIdentitiesOverlap(
  left: KeybindingDefinition,
  a: string,
  right: KeybindingDefinition,
  b: string,
  platform: NodeJS.Platform
): boolean {
  return keybindingConflictIdentities(left.id, a, platform).some((identity) =>
    keybindingConflictIdentities(right.id, b, platform).includes(identity)
  )
}

export function bindingsOverlap(
  left: KeybindingDefinition,
  a: string,
  right: KeybindingDefinition,
  b: string,
  platform: NodeJS.Platform
): boolean {
  return (
    keybindingConflictGroups(left).some((group) =>
      keybindingConflictGroups(right).includes(group)
    ) && bindingIdentitiesOverlap(left, a, right, b, platform)
  )
}

export function isDefaultKeybinding(
  definition: KeybindingDefinition,
  binding: string,
  platform: NodeJS.Platform
): boolean {
  // Previous defaults retain intentional sharing when profiles inherit or save them.
  return [
    ...getDefaultBindings(definition, platform),
    ...(getLegacySearchBindings(platform)[definition.id] ?? [])
  ].some((ownDefault) => bindingsOverlap(definition, binding, definition, ownDefault, platform))
}

export function getEffectiveKeybindingsForAction(
  actionId: KeybindingActionId,
  platform: NodeJS.Platform,
  overrides?: KeybindingOverrides
): string[] {
  const definition = DEFINITIONS_BY_ID.get(actionId)
  return definition
    ? getEffectiveKeybindingsForDefinition(definition, platform, overrides)
    : getConfiguredBindings(actionId, platform, overrides)
}

const implicitBindings = new WeakMap<KeybindingOverrides, Map<NodeJS.Platform, string[]>>()
const emptyOverrides: KeybindingOverrides = {}

export function getEffectiveKeybindingsForDefinition(
  definition: KeybindingDefinition,
  platform: NodeJS.Platform,
  overrides: KeybindingOverrides = emptyOverrides,
  definitions: readonly KeybindingDefinition[] = KEYBINDING_DEFINITIONS
): string[] {
  const configured = getConfiguredBindings(definition.id, platform, overrides, definition)
  if (!definition.implicitDefaultYields || Object.hasOwn(overrides, definition.id)) {
    return configured
  }
  const cacheable =
    definition === DEFINITIONS_BY_ID.get('terminal.toggleNativeChat') &&
    definitions === KEYBINDING_DEFINITIONS
  const cached = cacheable ? implicitBindings.get(overrides)?.get(platform) : undefined
  if (cached) {
    return cached
  }
  // Why: main routes its chords from the static registry, so plugin claims can't make them yield there.
  const claimants = isKeybindingInterceptedByMainProcess(definition)
    ? KEYBINDING_DEFINITIONS
    : definitions
  const groups = keybindingMainProcessConflictGroups(
    definition,
    claimants.map((other) => other.scope)
  )
  const effective = configured.filter(
    (binding) =>
      !claimants.some(
        (other) =>
          other.id !== definition.id &&
          Object.hasOwn(overrides, other.id) &&
          keybindingConflictGroups(other).some((group) => groups.has(group)) &&
          getConfiguredBindings(other.id, platform, overrides, other).some(
            (claim) =>
              bindingIdentitiesOverlap(definition, binding, other, claim, platform) &&
              !isDefaultKeybinding(other, claim, platform)
          )
      )
  )
  if (cacheable) {
    const byPlatform = implicitBindings.get(overrides) ?? new Map()
    byPlatform.set(platform, effective)
    implicitBindings.set(overrides, byPlatform)
  }
  return effective
}

export function normalizeTerminalShortcutPolicy(
  policy: TerminalShortcutPolicy | null | undefined
): TerminalShortcutPolicy {
  return policy === 'terminal-first' ? 'terminal-first' : 'orca-first'
}

/** Keeps only known action ids, preserving order and dropping duplicates. */
export function normalizeTerminalFirstShortcutExceptions(value: unknown): KeybindingActionId[] {
  if (!Array.isArray(value)) {
    return []
  }
  const normalized: KeybindingActionId[] = []
  for (const entry of value) {
    if (typeof entry === 'string' && isKeybindingActionId(entry) && !normalized.includes(entry)) {
      normalized.push(entry)
    }
  }
  return normalized
}

const TUI_CONFLICT_ACTIONS = new Set<KeybindingActionId>([
  'terminal.search',
  'terminal.clear',
  'terminal.selectAll',
  'terminal.splitRight',
  'terminal.splitDown',
  'terminal.closePane',
  'worktree.history.back',
  'worktree.history.forward'
])

export function isKeybindingAllowedInTerminal(definition: KeybindingDefinition): boolean {
  // Keep clipboard, input-source and pane navigation controls available.
  return (
    !TUI_CONFLICT_ACTIONS.has(definition.id) &&
    (definition.scope === 'terminal' || definition.allowInTerminal === true)
  )
}

export function isKeybindingPotentialTerminalConflict(definition: KeybindingDefinition): boolean {
  return !isKeybindingAllowedInTerminal(definition)
}

// Dictation passes through when voice is off; tests pin the other main and guest routing priorities.
const MAIN_PROCESS_INTERCEPTED_ACTIONS: Partial<
  Record<KeybindingActionId, 'beforeBrowserChords' | 'afterBrowserChords'>
> = {
  'worktree.history.back': 'beforeBrowserChords',
  'worktree.history.forward': 'beforeBrowserChords',
  'floatingTerminal.toggle': 'beforeBrowserChords',
  'zoom.in': 'beforeBrowserChords',
  'zoom.out': 'beforeBrowserChords',
  'zoom.reset': 'beforeBrowserChords',
  'app.settings': 'afterBrowserChords',
  'app.forceReload': 'afterBrowserChords',
  'worktree.palette': 'afterBrowserChords',
  'sidebar.left.toggle': 'afterBrowserChords',
  'sidebar.right.toggle': 'afterBrowserChords',
  'worktree.quickOpen': 'afterBrowserChords',
  'workspace.create': 'afterBrowserChords',
  'workspace.openBoard': 'afterBrowserChords',
  'view.tasks': 'afterBrowserChords',
  'dashboard.toggle': 'afterBrowserChords',
  'tab.previousRecent': 'beforeBrowserChords',
  'workspace.selectByIndex': 'afterBrowserChords',
  'tab.selectByIndex': 'afterBrowserChords',
  'tab.openQuickCommandsMenu': 'afterBrowserChords'
}

export function isKeybindingInterceptedByMainProcess(definition: KeybindingDefinition): boolean {
  return MAIN_PROCESS_INTERCEPTED_ACTIONS[definition.id] !== undefined
}

export function isKeybindingInterceptedBeforeBrowserChords(
  definition: KeybindingDefinition
): boolean {
  return MAIN_PROCESS_INTERCEPTED_ACTIONS[definition.id] === 'beforeBrowserChords'
}

export function keybindingIsActiveInContext(
  definition: KeybindingDefinition,
  options: KeybindingMatchOptions = {}
): boolean {
  if (options.context !== 'terminal') {
    return true
  }
  // Why: Orca-first keeps app shortcuts inside terminals; terminal-first is the escape hatch for shells and TUIs.
  if (normalizeTerminalShortcutPolicy(options.terminalShortcutPolicy) === 'orca-first') {
    return true
  }
  // Why: per-shortcut exceptions let the user opt a specific action back into Orca while a terminal is focused.
  return (
    isKeybindingAllowedInTerminal(definition) ||
    options.terminalFirstShortcutExceptions?.includes(definition.id) === true
  )
}

export function getActiveKeybindingsInContext(
  definition: KeybindingDefinition,
  platform: NodeJS.Platform,
  overrides?: KeybindingOverrides,
  options?: KeybindingMatchOptions
): string[] {
  if (keybindingIsActiveInContext(definition, options)) {
    return getEffectiveKeybindingsForDefinition(definition, platform, overrides)
  }
  if (definition.allowInTerminal !== 'non-default-chords' || !overrides?.[definition.id]) {
    return []
  }
  return getEffectiveKeybindingsForDefinition(definition, platform, overrides).filter(
    (binding) => !isDefaultKeybinding(definition, binding, platform)
  )
}
