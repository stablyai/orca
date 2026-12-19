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

describe('native chat appearance wideWidth persistence', () => {
  it('omits the default and clamps, rounds, and rejects invalid values', () => {
    expect(normalizeNativeChatAppearanceSettings({ wideWidth: 960 })).toBeUndefined()
    expect(normalizeNativeChatAppearanceSettings({ wideWidth: 960.4 })).toBeUndefined()
    expect(normalizeNativeChatAppearanceSettings({ wideWidth: 959.6 })).toBeUndefined()
    expect(normalizeNativeChatAppearanceSettings({ wideWidth: Number.NaN })).toBeUndefined()
    expect(
      normalizeNativeChatAppearanceSettings({ wideWidth: Number.POSITIVE_INFINITY })
    ).toBeUndefined()
    expect(
      normalizeNativeChatAppearanceSettings({ wideWidth: Number.NEGATIVE_INFINITY })
    ).toBeUndefined()
    expect(normalizeNativeChatAppearanceSettings({ wideWidth: '1200' })).toBeUndefined()
    expect(normalizeNativeChatAppearanceSettings({ wideWidth: null })).toBeUndefined()

    expect(normalizeNativeChatAppearanceSettings({ wideWidth: 100 })).toEqual({ wideWidth: 480 })
    expect(normalizeNativeChatAppearanceSettings({ wideWidth: 9999 })).toEqual({ wideWidth: 4000 })
    expect(normalizeNativeChatAppearanceSettings({ wideWidth: 1200.4 })).toEqual({
      wideWidth: 1200
    })
    expect(normalizeNativeChatAppearanceSettings({ wideWidth: 1200.6 })).toEqual({
      wideWidth: 1201
    })
  })

  it('resolves defaults and resets wideWidth while keeping unknown future keys', () => {
    expect(resolveNativeChatAppearanceSettings(undefined).wideWidth).toBe(960)
    expect(resolveNativeChatAppearanceSettings({ width: 'wide', wideWidth: 1200 })).toMatchObject({
      width: 'wide',
      wideWidth: 1200
    })

    const withFutureKey = normalizeNativeChatAppearanceSettings({
      width: 'wide',
      wideWidth: 1200,
      futureSetting: 'keep'
    })
    expect(withFutureKey).toEqual({
      width: 'wide',
      wideWidth: 1200,
      futureSetting: 'keep'
    })
    expect(resetNativeChatAppearanceSettings(withFutureKey)).toEqual({
      futureSetting: 'keep'
    })
  })
})
