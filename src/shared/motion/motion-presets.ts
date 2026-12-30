import type { MotionSwitchEffect } from './motion-effect-protocol'

export const MOTION_TARGET_IDS = ['rightSidebar.activityBar', 'chat.rightSidebarSegments'] as const

export type MotionTargetId = (typeof MOTION_TARGET_IDS)[number]

export type MotionAxis = 'horizontal' | 'vertical'

export type MotionRect = { x: number; y: number; width: number; height: number }

/** Plugin-declared switch effect, normalized by the host effect protocol. */
export type MotionPresetSpec = MotionSwitchEffect

export type MotionTargetDescriptor = {
  id: MotionTargetId
  axis: MotionAxis
  /** No core default: the official Orca behavior stays until a plugin preset is explicitly selected. */
  defaultPreset: MotionPresetSpec | null
}

export const MOTION_TARGETS: Record<MotionTargetId, MotionTargetDescriptor> = {
  'rightSidebar.activityBar': {
    id: 'rightSidebar.activityBar',
    axis: 'horizontal',
    defaultPreset: null
  },
  'chat.rightSidebarSegments': {
    id: 'chat.rightSidebarSegments',
    axis: 'horizontal',
    defaultPreset: null
  }
}

export function defaultMotionPresetForTarget(targetId: MotionTargetId): MotionPresetSpec | null {
  return MOTION_TARGETS[targetId].defaultPreset
}
