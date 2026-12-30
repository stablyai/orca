import type { GlobalSettings } from '../../settings/global-settings-types'
import { MOTION_TARGET_IDS } from '../../motion/motion-presets'
import {
  MOTION_PRESET_SELECTION_NONE,
  type MotionPresetByTarget,
  type MotionPresetSelection
} from '../../motion/motion-settings-types'

const PLUGIN_CONTENT_ID =
  /^plugin:[a-z0-9][a-z0-9-]{0,63}\.[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9-]{0,63}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPluginMotionContentId(value: unknown): value is `plugin:${string}` {
  return typeof value === 'string' && PLUGIN_CONTENT_ID.test(value)
}

function motionPresetSelection(value: unknown): MotionPresetSelection | undefined {
  if (value === null || value === MOTION_PRESET_SELECTION_NONE) {
    return MOTION_PRESET_SELECTION_NONE
  }
  return isPluginMotionContentId(value) ? value : undefined
}

export type PluginMotionPresetSettingsInput = { motionPresetByTarget?: unknown }

/** Keeps only known motion targets and valid plugin preset references; others fall back to none. */
export function normalizePluginMotionPresetSettings(
  input: PluginMotionPresetSettingsInput
): Partial<Pick<GlobalSettings, 'motionPresetByTarget'>> {
  if (!('motionPresetByTarget' in input)) {
    return {}
  }
  const next: MotionPresetByTarget = {}
  const raw = input.motionPresetByTarget
  if (isRecord(raw)) {
    for (const targetId of MOTION_TARGET_IDS) {
      if (!Object.hasOwn(raw, targetId)) {
        continue
      }
      const selection = motionPresetSelection(raw[targetId])
      if (selection !== undefined) {
        next[targetId] = selection
      }
    }
  }
  return { motionPresetByTarget: next }
}

/**
 * Applies only the targets a writer named onto the authoritative map. Renderer writers send a
 * target-scoped patch, so a stale snapshot cannot overwrite another target's newer choice or a
 * selection uninstalling a plugin cleared.
 */
export function mergePluginMotionPresetTargets(
  current: MotionPresetByTarget | undefined,
  patch: PluginMotionPresetSettingsInput['motionPresetByTarget']
): MotionPresetByTarget {
  const normalized = normalizePluginMotionPresetSettings({ motionPresetByTarget: patch })
  const merged: MotionPresetByTarget = { ...current }
  Object.assign(merged, normalized.motionPresetByTarget)
  return merged
}

/** Forgets an uninstalled plugin's motion preset selections so every target returns to the default. */
export function pluginMotionPresetSettingsAfterRemoval(
  settings: Pick<GlobalSettings, 'motionPresetByTarget'>,
  pluginKey: string
): Partial<GlobalSettings> {
  const current = settings.motionPresetByTarget
  if (!current) {
    return {}
  }
  const prefix = `plugin:${pluginKey}/`
  const next: MotionPresetByTarget = {}
  let changed = false
  for (const targetId of MOTION_TARGET_IDS) {
    const selection = current[targetId]
    if (selection === undefined) {
      continue
    }
    if (selection.startsWith(prefix)) {
      changed = true
      continue
    }
    next[targetId] = selection
  }
  return changed ? { motionPresetByTarget: next } : {}
}
