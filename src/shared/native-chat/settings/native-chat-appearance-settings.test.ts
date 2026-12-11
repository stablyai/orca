import { describe, expect, it } from 'vitest'
import {
  nativeChatCustomBackground,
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

describe('native chat background persistence', () => {
  it('keeps a half-typed value per mode but paints only a full hex color', () => {
    const typing = normalizeNativeChatAppearanceSettings({ backgroundDark: ' #12 ' })
    expect(typing).toEqual({ backgroundDark: '#12' })
    expect(nativeChatCustomBackground(typing, 'dark')).toBeUndefined()

    const chosen = normalizeNativeChatAppearanceSettings({
      backgroundDark: '#ABC',
      backgroundLight: '#faede9'
    })
    expect(nativeChatCustomBackground(chosen, 'dark')).toBe('#aabbcc')
    expect(nativeChatCustomBackground(chosen, 'light')).toBe('#faede9')
    expect(nativeChatCustomBackground({ backgroundDark: 'red' }, 'dark')).toBeUndefined()
    expect(resetNativeChatAppearanceSettings(chosen)).toBeUndefined()
  })
})
