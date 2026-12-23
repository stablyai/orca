import { describe, expect, it } from 'vitest'
import {
  normalizeNativeChatAppearanceSettings,
  resetNativeChatAppearanceSettings,
  resolveNativeChatAppearanceSettings
} from './native-chat-appearance-settings'

const FILE = '0b7c2f1e-3d4a-4b5c-9d8e-7f6a5b4c3d2e.jpg'

describe('chat background and glass message settings', () => {
  it('keeps a picked background, clamps its visibility and keeps glass on', () => {
    expect(
      normalizeNativeChatAppearanceSettings({
        backgroundImage: FILE,
        backgroundVisibility: 2,
        glassMessages: true
      })
    ).toEqual({ backgroundImage: FILE, backgroundVisibility: 10, glassMessages: true })
  })

  it('drops background names that are not main-generated files', () => {
    for (const backgroundImage of ['../secret.png', `${FILE}/../x.png`, 'image.svg', 'a.png']) {
      expect(normalizeNativeChatAppearanceSettings({ backgroundImage })).toBeUndefined()
    }
  })

  it('stores nothing for default values and reset clears the background', () => {
    expect(
      normalizeNativeChatAppearanceSettings({
        backgroundVisibility: 40,
        glassMessages: false
      })
    ).toBeUndefined()
    expect(
      resetNativeChatAppearanceSettings({ backgroundImage: FILE, fontSize: 16 })
    ).toBeUndefined()
  })
})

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
