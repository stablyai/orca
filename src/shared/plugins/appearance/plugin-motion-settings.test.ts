import { describe, expect, it } from 'vitest'
import {
  normalizePluginMotionPresetSettings,
  pluginMotionPresetSettingsAfterRemoval
} from './plugin-motion-settings'
import { normalizePluginOwnedSettings } from '../capabilities/plugin-owned-settings'

describe('plugin motion preset settings', () => {
  it('normalizes per-target selections and drops unknown targets or malformed references', () => {
    expect(normalizePluginMotionPresetSettings({})).toEqual({})
    expect(
      normalizePluginMotionPresetSettings({
        motionPresetByTarget: {
          'rightSidebar.activityBar': 'plugin:samples.aurora/aurora',
          'chat.rightSidebarSegments': 'none',
          mainTabBar: 'plugin:samples.aurora/aurora',
          'future.target': 'plugin:samples.aurora/aurora'
        }
      })
    ).toEqual({
      motionPresetByTarget: {
        'rightSidebar.activityBar': 'plugin:samples.aurora/aurora',
        'chat.rightSidebarSegments': 'none'
      }
    })
    expect(
      normalizePluginMotionPresetSettings({
        motionPresetByTarget: {
          'rightSidebar.activityBar': 'builtin:slide-magnetic',
          'chat.rightSidebarSegments': null
        }
      })
    ).toEqual({ motionPresetByTarget: { 'chat.rightSidebarSegments': 'none' } })
    expect(normalizePluginMotionPresetSettings({ motionPresetByTarget: 'not-an-object' })).toEqual({
      motionPresetByTarget: {}
    })
    expect(
      normalizePluginOwnedSettings({
        motionPresetByTarget: {
          'rightSidebar.activityBar': 'plugin:samples.aurora/aurora',
          mainTabBar: 'plugin:samples.aurora/aurora'
        }
      })
    ).toEqual({
      motionPresetByTarget: { 'rightSidebar.activityBar': 'plugin:samples.aurora/aurora' }
    })
  })

  it('clears only selections owned by a removed plugin', () => {
    const settings = {
      motionPresetByTarget: {
        'rightSidebar.activityBar': 'plugin:samples.aurora/aurora' as const,
        'chat.rightSidebarSegments': 'plugin:other.demo/soft' as const
      }
    }
    expect(pluginMotionPresetSettingsAfterRemoval(settings, 'samples.aurora')).toEqual({
      motionPresetByTarget: {
        'chat.rightSidebarSegments': 'plugin:other.demo/soft'
      }
    })
    expect(pluginMotionPresetSettingsAfterRemoval(settings, 'missing.plugin')).toEqual({})
    expect(
      pluginMotionPresetSettingsAfterRemoval({ motionPresetByTarget: {} }, 'samples.aurora')
    ).toEqual({})
  })
})
