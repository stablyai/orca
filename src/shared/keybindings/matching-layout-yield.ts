import type {
  KeybindingActionId,
  KeybindingDefinition,
  KeybindingInput,
  KeybindingMatchOptions,
  KeybindingOverrides
} from './types'
import {
  DIGIT_INDEX_KEY_PATTERN,
  KEYBINDING_DEFINITIONS,
  getKeybindingPlatform,
  isDigitIndexActionId
} from './definitions'
import { canonicalizeParsedKeybinding, hasModifier, parseKeybinding } from './parser'
import { normalizeKeybindingWithOptions } from './normalization'
import { digitKeyMatches, getKeybindingConflictIdentity, platformModifiers } from './matching-key'
import {
  getEffectiveKeybindingsForDefinition,
  isKeybindingInterceptedByMainProcess,
  keybindingIsActiveInContext,
  keybindingMainProcessConflictGroups,
  normalizeTerminalShortcutPolicy
} from './effective'
import { keybindingMatchesInput } from './matching-input'

const KNOWN_DEFINITION_IDS = new Set<string>(
  KEYBINDING_DEFINITIONS.map((definition) => definition.id)
)
const ALL_SCOPES = new Set<string>(KEYBINDING_DEFINITIONS.map((definition) => definition.scope))

function hasExplicitOverride(
  overrides: KeybindingOverrides | undefined,
  actionId: KeybindingActionId
): boolean {
  return (
    overrides !== undefined &&
    Object.hasOwn(overrides, actionId) &&
    Array.isArray(overrides[actionId])
  )
}

function isPrimaryUnshiftedEqualBinding(binding: string, platform: NodeJS.Platform): boolean {
  const parsed = parseKeybinding(binding)
  if (!parsed || parsed.doubleTapModifier || parsed.key !== 'Equal') {
    return false
  }
  const modifiers = platformModifiers(parsed, platform)
  const isMac = getKeybindingPlatform(platform) === 'darwin'
  return (
    modifiers.meta === isMac && modifiers.control === !isMac && !modifiers.alt && !modifiers.shift
  )
}

function rawDigitFromInput(input: KeybindingInput, platform: NodeJS.Platform): string | null {
  for (let value = 1; value <= 9; value++) {
    const digit = String(value)
    if (digitKeyMatches(input, digit, platform)) {
      return digit
    }
  }
  return null
}

function digitIndexBindingsMatchRawInput(
  bindings: readonly string[],
  input: KeybindingInput,
  platform: NodeJS.Platform
): boolean {
  const digit = rawDigitFromInput(input, platform)
  if (!digit) {
    return false
  }
  for (const binding of bindings) {
    const parsed = parseKeybinding(binding)
    if (!parsed || parsed.doubleTapModifier || !DIGIT_INDEX_KEY_PATTERN.test(parsed.key)) {
      continue
    }
    const candidate = canonicalizeParsedKeybinding({ ...parsed, key: digit })
    if (keybindingMatchesInput(candidate, input, platform, null)) {
      return true
    }
  }
  return false
}

function competitionGroups(definition: KeybindingDefinition): Set<string> {
  const groups = keybindingMainProcessConflictGroups(definition, ALL_SCOPES)
  if (
    !isKeybindingInterceptedByMainProcess(definition) &&
    (definition.scope === 'global' || definition.scope === 'tabs')
  ) {
    for (const scope of ALL_SCOPES) {
      if (scope !== 'browser') {
        groups.add(scope)
      }
    }
  }
  return groups
}

function setsIntersect(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  for (const value of left) {
    if (right.has(value)) {
      return true
    }
  }
  return false
}

// Why: layout-rebuilt and shifted-'=' matches yield to any competing action that directly claims the pressed chord (#72987).
export function otherActionClaimsInput(
  excludedDefinition: KeybindingDefinition,
  input: KeybindingInput,
  platform: NodeJS.Platform,
  overrides: KeybindingOverrides | undefined,
  options: KeybindingMatchOptions,
  extraOverrideConflictIdentity: string | null
): boolean {
  const excludedGroups = competitionGroups(excludedDefinition)
  const claims = (
    isDigitIndex: boolean,
    bindings: readonly string[],
    isExplicitOverride: boolean
  ): boolean => {
    if (
      extraOverrideConflictIdentity !== null &&
      isExplicitOverride &&
      bindings.some(
        (binding) =>
          getKeybindingConflictIdentity(binding, platform) === extraOverrideConflictIdentity
      )
    ) {
      return true
    }
    if (isDigitIndex) {
      return digitIndexBindingsMatchRawInput(bindings, input, platform)
    }
    return bindings.some((binding) => keybindingMatchesInput(binding, input, platform, null))
  }

  for (const definition of KEYBINDING_DEFINITIONS) {
    if (
      definition.id === excludedDefinition.id ||
      !keybindingIsActiveInContext(definition, options) ||
      !setsIntersect(excludedGroups, competitionGroups(definition))
    ) {
      continue
    }
    const bindings = getEffectiveKeybindingsForDefinition(definition, platform, overrides)
    if (
      claims(
        isDigitIndexActionId(definition.id),
        bindings,
        hasExplicitOverride(overrides, definition.id)
      )
    ) {
      return true
    }
  }
  const nonTerminalGlobalAllowed = !(
    options.context === 'terminal' &&
    normalizeTerminalShortcutPolicy(options.terminalShortcutPolicy) === 'terminal-first'
  )
  if (overrides && excludedDefinition.scope !== 'browser' && nonTerminalGlobalAllowed) {
    for (const [rawActionId, rawBindings] of Object.entries(overrides)) {
      if (
        rawActionId === excludedDefinition.id ||
        KNOWN_DEFINITION_IDS.has(rawActionId) ||
        (!rawActionId.startsWith('plugin:') && !rawActionId.startsWith('tab.newAgent.')) ||
        !Array.isArray(rawBindings)
      ) {
        continue
      }
      const normalizedBindings = rawBindings.flatMap((binding) => {
        const normalized = normalizeKeybindingWithOptions(binding)
        return normalized.ok ? [normalized.value] : []
      })
      if (claims(false, normalizedBindings, true)) {
        return true
      }
    }
  }
  return false
}

export function matchesYieldingShiftedEqualZoomIn(
  definition: KeybindingDefinition,
  effectiveBindings: readonly string[],
  input: KeybindingInput,
  platform: NodeJS.Platform,
  overrides: KeybindingOverrides | undefined,
  options: KeybindingMatchOptions
): boolean {
  // Why: '=' requires Shift on JIS/German/Swiss/Nordic layouts; let Mod+Equal match shifted '=' without stealing any other action's Mod+Shift+Equal or raw chord.
  if (
    !hasModifier(input, 'shift') ||
    !keybindingMatchesInput('Mod+Shift+Equal', input, platform, options.keyboardLayout) ||
    !effectiveBindings.some((binding) => isPrimaryUnshiftedEqualBinding(binding, platform))
  ) {
    return false
  }
  return !otherActionClaimsInput(
    definition,
    input,
    platform,
    overrides,
    options,
    getKeybindingConflictIdentity('Mod+Shift+Equal', platform)
  )
}
