import { findKeybindingConflicts } from './formatting'
import {
  getKeybindingDefinition,
  isKeybindingActionId,
  getLegacySearchBindings,
  isDigitIndexActionId,
  LEGACY_TAB_SWITCH_BINDINGS
} from './definitions'
import { getDefaultBindings, getEffectiveKeybindingsForAction } from './effective'
import { getKeybindingConflictIdentity, keybindingConflictIdentities } from './matching-key'
import type { KeybindingActionId, KeybindingConflict, KeybindingOverrides } from './types'

/** Explicit choices tied with another explicit choice: settleKeybindingConflicts drops them all. */
function rivaledExplicitActionIds(
  platform: NodeJS.Platform,
  explicitOverrides: KeybindingOverrides,
  ignoredActionIds: readonly KeybindingActionId[]
): ReadonlySet<KeybindingActionId> {
  const rivaled = new Set<KeybindingActionId>()
  if (Object.keys(explicitOverrides).length < 2) {
    return rivaled
  }
  for (const { actionIds } of findKeybindingConflicts(platform, explicitOverrides, {
    ignoredActionIds
  })) {
    const explicit = actionIds.filter((actionId) => Object.hasOwn(explicitOverrides, actionId))
    if (explicit.length > 1) {
      explicit.forEach((actionId) => rivaled.add(actionId))
    }
  }
  return rivaled
}

/** Ignored actions are inert: their overrides leave the resolved map and their defaults never conflict. */
export function resolveKeybindingOverrides(
  platform: NodeJS.Platform,
  rawExplicitOverrides: KeybindingOverrides,
  defaultOverrides: KeybindingOverrides,
  ignoredActionIds: readonly KeybindingActionId[] = []
): KeybindingOverrides {
  const explicitOverrides = omitKeybindingActionOverrides(rawExplicitOverrides, ignoredActionIds)
  const inherited = omitKeybindingActionOverrides({ ...defaultOverrides }, ignoredActionIds)
  for (const actionId of Object.keys(explicitOverrides)) {
    if (isKeybindingActionId(actionId)) {
      delete inherited[actionId]
    }
  }
  let cachedRivaled: ReadonlySet<KeybindingActionId> | null = null
  while (true) {
    const conflicts = findKeybindingConflicts(
      platform,
      { ...inherited, ...explicitOverrides },
      { includeMainProcessInterception: true, ignoredActionIds }
    )
    if (conflicts.length === 0) {
      return { ...inherited, ...explicitOverrides }
    }
    const rivaled: ReadonlySet<KeybindingActionId> =
      cachedRivaled ?? rivaledExplicitActionIds(platform, explicitOverrides, ignoredActionIds)
    cachedRivaled = rivaled
    let changed = false
    for (const conflict of conflicts) {
      // Why: rival choices are dropped next, so a default that yielded to them would leave the chord unbound.
      if (conflict.actionIds.some((actionId) => rivaled.has(actionId))) {
        continue
      }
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

/** A chord that defaults already gave up to this action must not make its other edits fail. */
export function keybindingConflictBlocksSave(
  { binding: chord, actionIds }: KeybindingConflict,
  actionId: KeybindingActionId,
  platform: NodeJS.Platform,
  currentOverrides: KeybindingOverrides
): boolean {
  const holdsChord = (id: KeybindingActionId): boolean =>
    getEffectiveKeybindingsForAction(id, platform, currentOverrides).some((binding) =>
      usesChord(id, binding, chord, platform)
    )
  return (
    actionIds.includes(actionId) &&
    !actionIds.every((id) =>
      id === actionId ? holdsChord(id) : Object.hasOwn(currentOverrides, id) && !holdsChord(id)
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
