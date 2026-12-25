import type { GlobalSettings } from '../../settings/global-settings-types'
import { MOTION_TARGET_IDS } from '../../motion/motion-presets'
import {
  MOTION_PRESET_SELECTION_NONE,
  type MotionPresetByTarget,
  type MotionPresetSelection
} from '../../motion/motion-settings-types'

const PLUGIN_CONTENT_ID =
  /^plugin:[a-z0-9][a-z0-9-]{0,63}\.[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9-]{0,63}$/

function motionPresetSelection(value: unknown): MotionPresetSelection | undefined {
  if (value === null || value === MOTION_PRESET_SELECTION_NONE) {
    return MOTION_PRESET_SELECTION_NONE
  }
  return typeof value === 'string' && PLUGIN_CONTENT_ID.test(value)
    ? (value as MotionPresetSelection)
    : undefined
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
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>
    for (const targetId of MOTION_TARGET_IDS) {
      if (!Object.hasOwn(record, targetId)) {
        continue
      }
      const selection = motionPresetSelection(record[targetId])
      if (selection !== undefined) {
        next[targetId] = selection
      }
    }
  }
  return { motionPresetByTarget: next }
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
