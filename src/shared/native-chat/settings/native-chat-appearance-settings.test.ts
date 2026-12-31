import { describe, expect, it } from 'vitest'
import { validateDesktopSettingsUpdate } from '../../desktop-settings/desktop-settings-update-schema'
import {
  nativeChatUsesCompactComposer,
  normalizeNativeChatAppearanceSettings,
  resetNativeChatAppearanceSettings,
  resolveNativeChatAppearanceSettings
} from './native-chat-appearance-settings'

describe('compactChatComposer appearance setting', () => {
  it('defaults to false and omits false during normalization', () => {
    expect(resolveNativeChatAppearanceSettings(undefined).compactChatComposer).toBe(false)
    expect(nativeChatUsesCompactComposer(undefined)).toBe(false)
    expect(nativeChatUsesCompactComposer({ nativeChatAppearance: {} })).toBe(false)
    expect(normalizeNativeChatAppearanceSettings({ compactChatComposer: false })).toBeUndefined()
    expect(normalizeNativeChatAppearanceSettings({ compactChatComposer: 'yes' })).toBeUndefined()
  })

  it('persists true cleanly, preserves unknown keys, and resets back to default', () => {
    const normalized = normalizeNativeChatAppearanceSettings({
      compactChatComposer: true,
      futureAppearanceFlag: 'keep'
    })
    expect(normalized).toEqual({
      compactChatComposer: true,
      futureAppearanceFlag: 'keep'
    })
    expect(resolveNativeChatAppearanceSettings(normalized).compactChatComposer).toBe(true)
    expect(nativeChatUsesCompactComposer({ nativeChatAppearance: normalized })).toBe(true)

    const reset = resetNativeChatAppearanceSettings(normalized)
    expect(reset).toEqual({ futureAppearanceFlag: 'keep' })
    expect(resolveNativeChatAppearanceSettings(reset).compactChatComposer).toBe(false)
  })

  it('passes desktop settings schema validation for boolean values and rejects invalid types', () => {
    expect(
      validateDesktopSettingsUpdate({ nativeChatAppearance: { compactChatComposer: true } })
    ).toEqual({
      nativeChatAppearance: { compactChatComposer: true }
    })
    expect(
      validateDesktopSettingsUpdate({ nativeChatAppearance: { compactChatComposer: false } })
    ).toEqual({
      nativeChatAppearance: { compactChatComposer: false }
    })
    expect(() =>
      validateDesktopSettingsUpdate({ nativeChatAppearance: { compactChatComposer: 'compact' } })
    ).toThrow(/Invalid settings update: nativeChatAppearance/)
  })
})
