import {
  DEFAULT_TERMINAL_THEME_DARK,
  DEFAULT_TERMINAL_THEME_LIGHT
} from '../terminal-themes/terminal-theme-defaults'
import {
  parseCustomTerminalThemeSelection,
  type TerminalCustomTheme
} from '../terminal-themes/terminal-custom-themes'
import {
  MAX_DICTATION_TERMS,
  normalizeDictationTerms,
  type DictationTerm
} from '../speech/dictation/dictation-dictionary'
import { isKeybindingActionId } from '../keybindings/definitions'
import type { KeybindingOverrides } from '../keybindings/types'
import { normalizeTaskProviderSettings } from '../work-items/task-providers'
import type { SettingsSyncConflictChoice } from './settings-sync-types'
import { MAX_CUSTOM_THEMES } from './settings-sync-schemas'
import { deepEqualSyncValue, PROTOTYPE_KEYS } from './settings-sync-canonical'
import { normalizeKeybindingValue, sanitizeCustomThemes } from './settings-sync-sanitizers'

export const SET_MERGE_SETTINGS_KEYS = new Set<string>([
  'disabledTuiAgents',
  'prBotAuthorOverrides',
  'visibleTaskProviders'
])

export const SET_MERGE_UI_KEYS = new Set<string>([
  'worktreeCardProperties',
  'statusBarItems',
  'activityBarHidden'
])

export const NON_EMPTY_SET_KEYS = new Set<string>(['visibleTaskProviders'])

export type SemanticMergeOutcome<T> = {
  readonly value: T
  readonly localChanged: boolean
  readonly remoteChanged: boolean
  readonly conflict: boolean
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  return value.filter((item): item is string => typeof item === 'string')
}

export function mergeStringSetThreeWay(args: {
  key: string
  base: unknown
  local: unknown
  remote: unknown
  conflictPolicy: 'prefer-remote' | 'prefer-local'
}): SemanticMergeOutcome<string[] | undefined> {
  const bArr = asStringArray(args.base)
  const lArr = asStringArray(args.local)
  const rArr = asStringArray(args.remote)
  if (!bArr || !lArr || !rArr) {
    const localChanged = !deepEqualSyncValue(args.local, args.base)
    const remoteChanged = !deepEqualSyncValue(args.remote, args.base)
    if (localChanged && remoteChanged && !deepEqualSyncValue(args.local, args.remote)) {
      return {
        value: args.conflictPolicy === 'prefer-remote' ? rArr : lArr,
        localChanged: true,
        remoteChanged: true,
        conflict: true
      }
    }
    return {
      value: localChanged ? lArr : remoteChanged ? rArr : lArr,
      localChanged,
      remoteChanged,
      conflict: false
    }
  }

  const bSet = new Set(bArr)
  const lSet = new Set(lArr)
  const rSet = new Set(rArr)
  const localRemoved = new Set(bArr.filter((item) => !lSet.has(item)))
  const remoteRemoved = new Set(bArr.filter((item) => !rSet.has(item)))
  const result: string[] = []
  const seen = new Set<string>()
  const pushUnique = (item: string) => {
    if (!seen.has(item)) {
      seen.add(item)
      result.push(item)
    }
  }
  for (const item of bArr) {
    if (!localRemoved.has(item) && !remoteRemoved.has(item)) {
      pushUnique(item)
    }
  }
  for (const item of rArr) {
    if (!bSet.has(item)) {
      pushUnique(item)
    }
  }
  for (const item of lArr) {
    if (!bSet.has(item)) {
      pushUnique(item)
    }
  }

  if (
    NON_EMPTY_SET_KEYS.has(args.key) &&
    result.length === 0 &&
    (lArr.length > 0 || rArr.length > 0)
  ) {
    return {
      value: args.conflictPolicy === 'prefer-remote' ? rArr : lArr,
      localChanged: true,
      remoteChanged: true,
      conflict: true
    }
  }

  return {
    value: result,
    localChanged: !deepEqualSyncValue(lArr, bArr),
    remoteChanged: !deepEqualSyncValue(rArr, bArr),
    conflict: false
  }
}

function mergeKeyedListThreeWay<T>(args: {
  base: readonly T[]
  local: readonly T[]
  remote: readonly T[]
  getId: (item: T) => string
  maxItems: number
  conflictPolicy: 'prefer-remote' | 'prefer-local'
  resolution?: SettingsSyncConflictChoice
}): SemanticMergeOutcome<T[]> {
  const bMap = new Map(args.base.map((item) => [args.getId(item), item]))
  const lMap = new Map(args.local.map((item) => [args.getId(item), item]))
  const rMap = new Map(args.remote.map((item) => [args.getId(item), item]))
  const allIds = Array.from(new Set([...bMap.keys(), ...lMap.keys(), ...rMap.keys()])).sort()

  const merged: T[] = []
  let localChanged = false
  let remoteChanged = false
  let conflict = false
  const effectivePolicy =
    args.resolution === 'local'
      ? 'prefer-local'
      : args.resolution === 'cloud'
        ? 'prefer-remote'
        : args.conflictPolicy

  for (const id of allIds) {
    const b = bMap.get(id)
    const l = lMap.get(id)
    const r = rMap.get(id)
    const lCh = !deepEqualSyncValue(l, b)
    const rCh = !deepEqualSyncValue(r, b)
    if (lCh) {
      localChanged = true
    }
    if (rCh) {
      remoteChanged = true
    }
    let chosen: T | undefined
    if (!lCh && !rCh) {
      chosen = l
    } else if (lCh && !rCh) {
      chosen = l
    } else if (!lCh && rCh) {
      chosen = r
    } else if (deepEqualSyncValue(l, r)) {
      chosen = l
    } else {
      conflict = true
      chosen = effectivePolicy === 'prefer-remote' ? r : l
    }
    if (chosen !== undefined) {
      merged.push(chosen)
    }
  }

  // Capacity overflow after merging independent additions is an explicit conflict rather than silent truncation.
  if (merged.length > args.maxItems) {
    const fallback = effectivePolicy === 'prefer-remote' ? [...args.remote] : [...args.local]
    return {
      value: fallback.slice(0, args.maxItems),
      localChanged,
      remoteChanged,
      conflict: true
    }
  }

  return { value: merged, localChanged, remoteChanged, conflict }
}

export function mergeCustomThemesThreeWay(args: {
  base: unknown
  local: unknown
  remote: unknown
  conflictPolicy: 'prefer-remote' | 'prefer-local'
  resolution?: SettingsSyncConflictChoice
}): SemanticMergeOutcome<TerminalCustomTheme[]> {
  return mergeKeyedListThreeWay({
    base: sanitizeCustomThemes(args.base),
    local: sanitizeCustomThemes(args.local),
    remote: sanitizeCustomThemes(args.remote),
    getId: (t) => t.id,
    maxItems: MAX_CUSTOM_THEMES,
    conflictPolicy: args.conflictPolicy,
    resolution: args.resolution
  })
}

export function mergeDictationTermsThreeWay(args: {
  base: unknown
  local: unknown
  remote: unknown
  conflictPolicy: 'prefer-remote' | 'prefer-local'
  resolution?: SettingsSyncConflictChoice
}): SemanticMergeOutcome<DictationTerm[]> {
  return mergeKeyedListThreeWay({
    base: normalizeDictationTerms(args.base) ?? [],
    local: normalizeDictationTerms(args.local) ?? [],
    remote: normalizeDictationTerms(args.remote) ?? [],
    getId: (e) => `${e.term}\u0000${e.heardAs ?? ''}`,
    maxItems: MAX_DICTATION_TERMS,
    conflictPolicy: args.conflictPolicy,
    resolution: args.resolution
  })
}

export function normalizeRawKeybindingBucket(
  raw: Record<string, unknown> | undefined
): Record<string, string[]> | undefined {
  if (!raw) {
    return undefined
  }
  const out: Record<string, string[]> = {}
  for (const [actionId, value] of Object.entries(raw)) {
    if (PROTOTYPE_KEYS.has(actionId)) {
      continue
    }
    const normalized = normalizeKeybindingValue(value)
    if (normalized !== null) {
      Object.defineProperty(out, actionId, {
        value: normalized,
        enumerable: true,
        writable: true,
        configurable: true
      })
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function toKeybindingOverrides(
  raw: Record<string, unknown> | undefined
): KeybindingOverrides {
  const normalized = normalizeRawKeybindingBucket(raw)
  if (!normalized) {
    return {}
  }
  const out: KeybindingOverrides = {}
  for (const [actionId, chords] of Object.entries(normalized)) {
    if (isKeybindingActionId(actionId)) {
      out[actionId] = chords
    }
  }
  return out
}

export function repairDanglingCustomThemeSelections(settings: Record<string, unknown>): void {
  const themes = Array.isArray(settings.terminalCustomThemes)
    ? sanitizeCustomThemes(settings.terminalCustomThemes)
    : null
  if (!themes) {
    return
  }
  const validIds = new Set(themes.map((t) => t.id))
  const fallbacks = {
    terminalThemeDark: DEFAULT_TERMINAL_THEME_DARK,
    terminalThemeLight: DEFAULT_TERMINAL_THEME_LIGHT
  } as const
  for (const key of ['terminalThemeDark', 'terminalThemeLight'] as const) {
    const val = settings[key]
    if (typeof val === 'string') {
      const customId = parseCustomTerminalThemeSelection(val)
      if (customId !== null && !validIds.has(customId)) {
        settings[key] = fallbacks[key]
      }
    }
  }
}

export function reconcileTaskProviderInvariants(settings: Record<string, unknown>): void {
  if (!('visibleTaskProviders' in settings) && !('defaultTaskSource' in settings)) {
    return
  }
  const normalized = normalizeTaskProviderSettings({
    visibleTaskProviders: settings.visibleTaskProviders,
    defaultTaskSource: settings.defaultTaskSource
  })
  if ('visibleTaskProviders' in settings) {
    settings.visibleTaskProviders = normalized.visibleTaskProviders
  }
  if ('defaultTaskSource' in settings) {
    settings.defaultTaskSource = normalized.defaultTaskSource
  }
}
