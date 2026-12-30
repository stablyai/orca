import type { MotionTargetId } from './motion-presets'

export const MOTION_PRESET_SELECTION_NONE = 'none'

export type MotionPresetSelection = typeof MOTION_PRESET_SELECTION_NONE | `plugin:${string}`

export type MotionPresetByTarget = Partial<Record<MotionTargetId, MotionPresetSelection>>
