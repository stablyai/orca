import { describe, expect, it } from 'vitest'
import { MOTION_TARGET_IDS, defaultMotionPresetForTarget } from './motion-presets'

describe('motion target defaults', () => {
  it('leaves every motion target on the official Orca default with no built-in preset', () => {
    for (const targetId of MOTION_TARGET_IDS) {
      expect(defaultMotionPresetForTarget(targetId)).toBeNull()
    }
  })
})
