import { findKeybindingConflicts } from './formatting'
import {
  getKeybindingDefinition,
  isKeybindingActionId,
  getLegacySearchBindings,
  isDigitIndexActionId,
  LEGACY_TAB_SWITCH_BINDINGS
} from './definitions'
import { getDefaultBindings, getEffectiveKeybindingsForAction } from './effective'
import { keybindingFileDiagnostic } from './keybinding-diagnostic-copy'
import { fileEditorBindingError } from './normalization'
import { getKeybindingConflictIdentity, keybindingConflictIdentities } from './matching-key'
import type {
  KeybindingActionId,
  KeybindingConflict,
  KeybindingFileDiagnostic,
  KeybindingOverrides
} from './types'

// Filter the active view only. A shared Option chord can still work on other platforms.
function omitReservedEditorBindings(
  platform: NodeJS.Platform,
  overrides: KeybindingOverrides,
  diagnostics?: KeybindingFileDiagnostic[]
): KeybindingOverrides {
  if (platform !== 'darwin') {
    return overrides
  }
  const ignored: KeybindingActionId[] = []
  for (const [actionId, bindings] of Object.entries(overrides)) {
    if (!isKeybindingActionId(actionId) || !bindings) {
      continue
    }
    const failure = fileEditorBindingError(actionId, bindings, platform)
    if (failure) {
      ignored.push(actionId)
      diagnostics?.push(
        keybindingFileDiagnostic(
          { severity: 'error', actionId },
          'shortcutIgnored',
          { actionId, reason: failure.error },
          failure.errorCode
        )
      )
    }
  }
  return omitKeybindingActionOverrides(overrides, ignored)
}

/** Rival saved choices are ignored, so drop them before any default yields its chord to them. */
export function omitRivalKeybindingOverrides(
  platform: NodeJS.Platform,
  rawOverrides: KeybindingOverrides,
  diagnostics: KeybindingFileDiagnostic[],
  ignoredActionIds: readonly KeybindingActionId[]
): KeybindingOverrides {
  const savedOverrides = omitReservedEditorBindings(platform, rawOverrides, diagnostics)
  const rivals = new Set<KeybindingActionId>()
  for (const { actionIds } of findKeybindingConflicts(platform, savedOverrides, {
    ignoredActionIds
  })) {
    const saved = actionIds.filter((actionId) => Object.hasOwn(savedOverrides, actionId))
    if (saved.length > 1) {
      saved.forEach((actionId) => rivals.add(actionId))
    }
  }
  if (rivals.size === 0) {
    return savedOverrides
  }
  const actionIds = [...rivals]
  diagnostics.push(
    keybindingFileDiagnostic({ severity: 'error', actionIds }, 'conflictingOverrides', {
      actions: actionIds
        .map((actionId) => getKeybindingDefinition(actionId)?.title ?? actionId)
        .join(', ')
    })
  )
  return omitKeybindingActionOverrides(savedOverrides, actionIds)
}

/** Ignored actions are inert: their overrides leave the resolved map and their defaults never conflict. */
export function resolveKeybindingOverrides(
  platform: NodeJS.Platform,
  rawExplicitOverrides: KeybindingOverrides,
  defaultOverrides: KeybindingOverrides,
  ignoredActionIds: readonly KeybindingActionId[] = []
): KeybindingOverrides {
  // Settings previews pending edits before the file reader filters saved rivals.
  const explicitOverrides = omitKeybindingActionOverrides(
    omitReservedEditorBindings(platform, rawExplicitOverrides),
    ignoredActionIds
  )
  const inherited = omitKeybindingActionOverrides({ ...defaultOverrides }, ignoredActionIds)
  for (const actionId of Object.keys(explicitOverrides)) {
    if (isKeybindingActionId(actionId)) {
      delete inherited[actionId]
    }
  }
  while (true) {
    const conflicts = findKeybindingConflicts(
      platform,
      { ...inherited, ...explicitOverrides },
      { includeMainProcessInterception: true, ignoredActionIds }
    )
    let changed = false
    for (const conflict of conflicts) {
      const identity = getKeybindingConflictIdentity(conflict.binding, platform)
      for (const actionId of conflict.actionIds) {
        const definition = getKeybindingDefinition(actionId)
        // Fresh profiles must also yield the new search default to shared explicit choices.
        const bindings =
          inherited[actionId] ??
          (actionId === 'worktree.palette' &&
          definition &&
          !Object.hasOwn(explicitOverrides, actionId)
            ? getDefaultBindings(definition, platform)
            : undefined)
        if (!bindings) {
          continue
        }
        const retained = bindings.filter(
          (binding) => !keybindingConflictIdentities(actionId, binding, platform).includes(identity)
        )
        if (retained.length !== bindings.length) {
          // Keep an empty mask: falling back to a swapped default can introduce another conflict.
          inherited[actionId] = retained
          changed = true
        }
      }
    }
    if (!changed) {
      return { ...inherited, ...explicitOverrides }
    }
  }
}

/** Settings keeps a switched-off action's saved chord, but no default gives that chord up for it. */
export function resolveStoredKeybindingOverrides(
  platform: NodeJS.Platform,
  saved: KeybindingOverrides,
  defaultOverrides: KeybindingOverrides,
  ignoredActionIds: readonly KeybindingActionId[],
  unavailableActionIds: readonly KeybindingActionId[] = []
): KeybindingOverrides {
  const resolved = resolveKeybindingOverrides(platform, saved, defaultOverrides, [
    ...ignoredActionIds,
    ...unavailableActionIds
  ])
  for (const actionId of unavailableActionIds) {
    const bindings = saved[actionId]
    if (bindings) {
      resolved[actionId] = bindings
    }
  }
  return resolved
}

function usesChord(
  actionId: KeybindingActionId,
  binding: string,
  chord: string,
  platform: NodeJS.Platform
): boolean {
  return keybindingConflictIdentities(actionId, binding, platform).includes(
    getKeybindingConflictIdentity(chord, platform)
  )
}

/** A lone saved choice beats defaults, which lose only that chord; rival choices are both ignored. */
export function settleKeybindingConflicts(
  platform: NodeJS.Platform,
  conflicts: readonly KeybindingConflict[],
  overrides: KeybindingOverrides
): { ignored: Set<KeybindingActionId>; yielded: KeybindingOverrides } {
  const ignored = new Set<KeybindingActionId>()
  const yielded: KeybindingOverrides = {}
  for (const { binding: chord, actionIds } of conflicts) {
    const custom = actionIds.filter((actionId) => Object.hasOwn(overrides, actionId))
    const builtIn = actionIds.filter((actionId) => !Object.hasOwn(overrides, actionId))
    // A 1-9 default is one entry, so it would lose nine keys for a single digit.
    const costsDigitRange = builtIn.some(isDigitIndexActionId) && !custom.some(isDigitIndexActionId)
    if (custom.length !== 1 || costsDigitRange) {
      custom.forEach((actionId) => ignored.add(actionId))
      continue
    }
    for (const actionId of builtIn) {
      const definition = getKeybindingDefinition(actionId)
      const bindings =
        yielded[actionId] ?? (definition ? getDefaultBindings(definition, platform) : [])
      yielded[actionId] = bindings.filter(
        (binding) => !usesChord(actionId, binding, chord, platform)
      )
    }
  }
  return { ignored, yielded }
}

/** A chord this action holds because defaults or switched-off actions gave it up must not make its other edits fail. */
export function keybindingConflictBlocksSave(
  { binding: chord, actionIds }: KeybindingConflict,
  actionId: KeybindingActionId,
  platform: NodeJS.Platform,
  currentOverrides: KeybindingOverrides,
  unavailableActionIds: readonly KeybindingActionId[] = []
): boolean {
  const holdsChord = (id: KeybindingActionId): boolean =>
    getEffectiveKeybindingsForAction(id, platform, currentOverrides).some((binding) =>
      usesChord(id, binding, chord, platform)
    )
  return (
    actionIds.includes(actionId) &&
    !actionIds.every((id) =>
      id === actionId
        ? holdsChord(id)
        : unavailableActionIds.includes(id) ||
          (Object.hasOwn(currentOverrides, id) && !holdsChord(id))
    )
  )
}

export function getKeybindingResetBindings(
  actionId: KeybindingActionId,
  platform: NodeJS.Platform,
  commonOverrides: KeybindingOverrides
): string[] | null {
  if (Object.hasOwn(commonOverrides, actionId)) {
    return null
  }
  // Persist rollout resets so another profile's inherited defaults cannot reappear.
  const migratedAction =
    Object.hasOwn(LEGACY_TAB_SWITCH_BINDINGS, actionId) ||
    Object.hasOwn(getLegacySearchBindings(platform), actionId)
  const definition = getKeybindingDefinition(actionId)
  return migratedAction && definition ? getDefaultBindings(definition, platform) : null
}

export function omitKeybindingActionOverrides(
  overrides: KeybindingOverrides,
  actionIds: readonly KeybindingActionId[]
): KeybindingOverrides {
  if (!actionIds.some((actionId) => Object.hasOwn(overrides, actionId))) {
    return overrides
  }
  const next = { ...overrides }
  for (const actionId of actionIds) {
    delete next[actionId]
  }
  return next
}
