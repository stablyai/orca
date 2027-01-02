import { describe, expect, it } from 'vitest'
import {
  pluginThemeBackgroundSchema,
  tolerantPluginThemeBackground,
  tolerantPluginThemeBackgroundRegistration
} from './plugin-theme-background'

describe('plugin theme background chatOpacity', () => {
  it('accepts boundary and mid-range chatOpacity values in strict schema', () => {
    expect(
      pluginThemeBackgroundSchema.safeParse({ path: 'images/bg.webp', chatOpacity: 0.35 }).success
    ).toBe(true)
    expect(
      pluginThemeBackgroundSchema.safeParse({ path: 'images/bg.webp', chatOpacity: 0.5 }).success
    ).toBe(true)
    expect(
      pluginThemeBackgroundSchema.safeParse({ path: 'images/bg.webp', chatOpacity: 1 }).success
    ).toBe(true)
    expect(pluginThemeBackgroundSchema.safeParse({ path: 'images/bg.webp' }).success).toBe(true)
  })

  it('rejects out-of-range and non-finite chatOpacity values in strict schema', () => {
    for (const badValue of [0.2, -0.1, 1.2, Number.NaN, Number.POSITIVE_INFINITY, '0.5']) {
      expect(
        pluginThemeBackgroundSchema.safeParse({ path: 'images/bg.webp', chatOpacity: badValue })
          .success
      ).toBe(false)
    }
  })

  it('clamps finite out-of-range chatOpacity values in tolerant parser while keeping media paths', () => {
    expect(
      tolerantPluginThemeBackground({
        path: 'images/bg.webp',
        videoPath: 'images/bg.mp4',
        chatOpacity: 0.1
      })
    ).toEqual({
      path: 'images/bg.webp',
      videoPath: 'images/bg.mp4',
      opacity: undefined,
      chatOpacity: 0.35,
      size: undefined,
      position: undefined
    })

    expect(
      tolerantPluginThemeBackground({
        path: 'images/bg.webp',
        videoPath: 'images/bg.mp4',
        chatOpacity: 1.5
      })
    ).toEqual({
      path: 'images/bg.webp',
      videoPath: 'images/bg.mp4',
      opacity: undefined,
      chatOpacity: 1,
      size: undefined,
      position: undefined
    })
  })

  it('falls back to undefined for invalid chatOpacity types without dropping background paths', () => {
    for (const badValue of ['bad', Number.NaN, Number.POSITIVE_INFINITY, null]) {
      expect(
        tolerantPluginThemeBackground({
          path: 'images/bg.webp',
          videoPath: 'images/bg.mp4',
          chatOpacity: badValue
        })
      ).toEqual({
        path: 'images/bg.webp',
        videoPath: 'images/bg.mp4',
        opacity: undefined,
        chatOpacity: undefined,
        size: undefined,
        position: undefined
      })
    }
  })

  it('preserves valid chatOpacity through registration schema and drops invalid registrations', () => {
    const url = 'orca-plugin-image://installed/acme.theme/0123456789abcdef0123456789abcdef/theme-0'
    const valid = tolerantPluginThemeBackgroundRegistration.parse({
      url,
      chatOpacity: 0.42
    })
    expect(valid?.chatOpacity).toBe(0.42)

    const invalid = tolerantPluginThemeBackgroundRegistration.parse({
      url,
      chatOpacity: 0.2
    })
    expect(invalid).toBeUndefined()
  })
})
