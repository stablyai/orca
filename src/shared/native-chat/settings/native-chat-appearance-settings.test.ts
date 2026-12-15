import { describe, expect, it } from 'vitest'
import {
  normalizeNativeChatAppearanceSettings,
  resetNativeChatAppearanceSettings,
  resolveNativeChatAppearanceSettings
} from './native-chat-appearance-settings'

describe('native chat appearance lineHeight persistence', () => {
  it('omits the default and clamps, rounds, and rejects invalid values', () => {
    expect(normalizeNativeChatAppearanceSettings({ lineHeight: 1.5 })).toBeUndefined()
    expect(normalizeNativeChatAppearanceSettings({ lineHeight: 1.504 })).toBeUndefined()
    expect(normalizeNativeChatAppearanceSettings({ lineHeight: Number.NaN })).toBeUndefined()
    expect(
      normalizeNativeChatAppearanceSettings({ lineHeight: Number.POSITIVE_INFINITY })
    ).toBeUndefined()
    expect(normalizeNativeChatAppearanceSettings({ lineHeight: '1.8' })).toBeUndefined()

    expect(normalizeNativeChatAppearanceSettings({ lineHeight: 0.5 })).toEqual({ lineHeight: 1.2 })
    expect(normalizeNativeChatAppearanceSettings({ lineHeight: 4 })).toEqual({ lineHeight: 2.2 })
    expect(normalizeNativeChatAppearanceSettings({ lineHeight: 1.666 })).toEqual({
      lineHeight: 1.67
    })
  })

  it('resolves defaults and resets lineHeight while keeping unknown future keys', () => {
    expect(resolveNativeChatAppearanceSettings(undefined).lineHeight).toBe(1.5)
    expect(resolveNativeChatAppearanceSettings({ lineHeight: 1.8 }).lineHeight).toBe(1.8)

    const withFutureKey = normalizeNativeChatAppearanceSettings({
      lineHeight: 1.8,
      fontSize: 15,
      futureSetting: 'keep'
    })
    expect(withFutureKey).toEqual({
      lineHeight: 1.8,
      fontSize: 15,
      futureSetting: 'keep'
    })
    expect(resetNativeChatAppearanceSettings(withFutureKey)).toEqual({
      futureSetting: 'keep'
    })
  })
})

it('round-trips paragraph spacing independently and resets it without dropping future settings', () => {
  const saved = normalizeNativeChatAppearanceSettings({
    paragraphSpacing: 150,
    lineHeight: 1.8,
    futureSetting: 'keep'
  })
  expect(resolveNativeChatAppearanceSettings(saved)).toMatchObject({
    paragraphSpacing: 150,
    lineHeight: 1.8
  })
  expect(resetNativeChatAppearanceSettings(saved)).toEqual({ futureSetting: 'keep' })
  expect(normalizeNativeChatAppearanceSettings({ paragraphSpacing: 100 })).toBeUndefined()
  expect(normalizeNativeChatAppearanceSettings({ paragraphSpacing: Number.NaN })).toBeUndefined()
  expect(normalizeNativeChatAppearanceSettings({ paragraphSpacing: 500 })).toEqual({
    paragraphSpacing: 200
  })
  expect(normalizeNativeChatAppearanceSettings({ paragraphSpacing: 0 })).toEqual({
    paragraphSpacing: 50
  })
})
