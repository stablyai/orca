import { describe, expect, it } from 'vitest'
import {
  isNativeChatVisualDisplayMode,
  nativeChatVisualsEnabled,
  normalizeNativeChatVisualSettingsUpdate,
  resolveNativeChatVisualDisplayMode
} from './native-chat-visual-display-mode'

describe('native chat visual display mode', () => {
  it('validates supported display modes', () => {
    expect(isNativeChatVisualDisplayMode('inline')).toBe(true)
    expect(isNativeChatVisualDisplayMode('browser-tab')).toBe(true)
    expect(isNativeChatVisualDisplayMode('system-browser')).toBe(true)
    expect(isNativeChatVisualDisplayMode('off')).toBe(true)

    expect(isNativeChatVisualDisplayMode('popup')).toBe(false)
    expect(isNativeChatVisualDisplayMode(undefined)).toBe(false)
    expect(isNativeChatVisualDisplayMode(false)).toBe(false)
  })

  it('resolves effective display mode and legacy fallback', () => {
    expect(resolveNativeChatVisualDisplayMode(undefined)).toBe('inline')
    expect(resolveNativeChatVisualDisplayMode(null)).toBe('inline')
    expect(resolveNativeChatVisualDisplayMode({})).toBe('inline')
    expect(resolveNativeChatVisualDisplayMode({ nativeChatInlineVisuals: true })).toBe('inline')
    expect(resolveNativeChatVisualDisplayMode({ nativeChatInlineVisuals: false })).toBe('off')

    expect(
      resolveNativeChatVisualDisplayMode({
        nativeChatVisualDisplayMode: 'browser-tab',
        nativeChatInlineVisuals: true
      })
    ).toBe('browser-tab')
    expect(
      resolveNativeChatVisualDisplayMode({
        nativeChatVisualDisplayMode: 'browser-tab'
      })
    ).toBe('browser-tab')
    expect(
      resolveNativeChatVisualDisplayMode({
        nativeChatVisualDisplayMode: 'system-browser'
      })
    ).toBe('system-browser')
    expect(
      resolveNativeChatVisualDisplayMode({
        nativeChatVisualDisplayMode: 'off'
      })
    ).toBe('off')
    expect(
      resolveNativeChatVisualDisplayMode({
        nativeChatVisualDisplayMode: 'off',
        nativeChatInlineVisuals: false
      })
    ).toBe('off')
    expect(
      resolveNativeChatVisualDisplayMode({
        nativeChatVisualDisplayMode: 'browser-tab',
        nativeChatInlineVisuals: false
      })
    ).toBe('off')
    expect(
      resolveNativeChatVisualDisplayMode({
        nativeChatVisualDisplayMode: 'system-browser',
        nativeChatInlineVisuals: false
      })
    ).toBe('off')
    expect(
      resolveNativeChatVisualDisplayMode({
        nativeChatVisualDisplayMode: 'off',
        nativeChatInlineVisuals: true
      })
    ).toBe('inline')
    expect(
      resolveNativeChatVisualDisplayMode({
        nativeChatVisualDisplayMode: 'invalid',
        nativeChatInlineVisuals: false
      })
    ).toBe('off')

    expect(nativeChatVisualsEnabled({ nativeChatVisualDisplayMode: 'inline' })).toBe(true)
    expect(nativeChatVisualsEnabled({ nativeChatVisualDisplayMode: 'browser-tab' })).toBe(true)
    expect(nativeChatVisualsEnabled({ nativeChatVisualDisplayMode: 'system-browser' })).toBe(true)
    expect(nativeChatVisualsEnabled({ nativeChatVisualDisplayMode: 'off' })).toBe(false)
    expect(nativeChatVisualsEnabled({ nativeChatInlineVisuals: false })).toBe(false)
  })

  it('keeps nativeChatVisualDisplayMode and legacy nativeChatInlineVisuals synced on write', () => {
    expect(
      normalizeNativeChatVisualSettingsUpdate({ nativeChatVisualDisplayMode: 'browser-tab' })
    ).toEqual({
      nativeChatVisualDisplayMode: 'browser-tab',
      nativeChatInlineVisuals: true
    })

    expect(normalizeNativeChatVisualSettingsUpdate({ nativeChatVisualDisplayMode: 'off' })).toEqual(
      {
        nativeChatVisualDisplayMode: 'off',
        nativeChatInlineVisuals: false
      }
    )

    expect(
      normalizeNativeChatVisualSettingsUpdate({ nativeChatVisualDisplayMode: 'unexpected' })
    ).toEqual({
      nativeChatVisualDisplayMode: 'inline',
      nativeChatInlineVisuals: true
    })

    expect(
      normalizeNativeChatVisualSettingsUpdate(
        { nativeChatInlineVisuals: false },
        { nativeChatVisualDisplayMode: 'browser-tab', nativeChatInlineVisuals: true }
      )
    ).toEqual({
      nativeChatVisualDisplayMode: 'off',
      nativeChatInlineVisuals: false
    })

    expect(
      normalizeNativeChatVisualSettingsUpdate(
        { nativeChatInlineVisuals: true },
        { nativeChatVisualDisplayMode: 'off', nativeChatInlineVisuals: false }
      )
    ).toEqual({
      nativeChatVisualDisplayMode: 'inline',
      nativeChatInlineVisuals: true
    })

    expect(
      normalizeNativeChatVisualSettingsUpdate(
        { nativeChatInlineVisuals: true },
        { nativeChatVisualDisplayMode: 'system-browser', nativeChatInlineVisuals: true }
      )
    ).toEqual({
      nativeChatVisualDisplayMode: 'system-browser',
      nativeChatInlineVisuals: true
    })

    const unrelated: Record<string, unknown> = { nativeChatLinkPreviews: false }
    expect(normalizeNativeChatVisualSettingsUpdate(unrelated)).toEqual({})
  })
})
