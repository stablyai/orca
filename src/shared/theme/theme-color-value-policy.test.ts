import { describe, expect, it } from 'vitest'
import {
  hasThemeGradientValueSyntax,
  isPaintableThemeGradientValue
} from './theme-color-value-policy'
import { parsePluginAppThemeArtifact } from '../plugins/artifacts/plugin-theme-artifact'

describe('theme gradient value policy', () => {
  it('accepts valid linear-gradient forms including multi-stop prism spectra and transparent tails', () => {
    const obsidianIdle =
      'linear-gradient(120deg, rgba(255, 255, 255, 0.32) 0%, rgba(66, 133, 244, 0.45) 28%, rgba(155, 114, 203, 0.45) 56%, rgba(234, 67, 53, 0.35) 80%, rgba(251, 188, 4, 0.25) 100%)'
    const obsidianFocus =
      'linear-gradient(120deg, rgba(255, 255, 255, 0.96) 0%, #4285F4 24%, #9B72CB 50%, #EA4335 74%, #FBBC04 92%, transparent 100%)'

    expect(isPaintableThemeGradientValue(obsidianIdle)).toBe(true)
    expect(isPaintableThemeGradientValue(obsidianFocus)).toBe(true)
    expect(hasThemeGradientValueSyntax(obsidianIdle)).toBe(true)
    expect(hasThemeGradientValueSyntax(obsidianFocus)).toBe(true)

    expect(isPaintableThemeGradientValue('linear-gradient(#111, #eee)')).toBe(true)
    expect(
      isPaintableThemeGradientValue('linear-gradient(0.5turn, #111 0% 25%, #eee 75% 100%)')
    ).toBe(true)
    expect(
      isPaintableThemeGradientValue('linear-gradient(1.5rad, oklch(0.7 0.15 240), #fff)')
    ).toBe(true)
    expect(
      isPaintableThemeGradientValue(
        'linear-gradient(to top right, color-mix(in srgb, #4285f4 60%, transparent) 0%, #fbbc04 100%)'
      )
    ).toBe(true)
    expect(isPaintableThemeGradientValue('linear-gradient(200grad, red 10%, blue 90%)')).toBe(true)
  })

  it('accepts valid conic-gradient forms with optional from angle and at position', () => {
    expect(
      isPaintableThemeGradientValue(
        'conic-gradient(from 90deg at 50% 50%, #4285F4 0%, #9B72CB 33%, #EA4335 66%, #4285F4 100%)'
      )
    ).toBe(true)
    expect(isPaintableThemeGradientValue('conic-gradient(from -45deg, #000, #fff)')).toBe(true)
    expect(isPaintableThemeGradientValue('conic-gradient(at top left, #000 0%, #fff 100%)')).toBe(
      true
    )
    expect(isPaintableThemeGradientValue('conic-gradient(at center, #000, transparent)')).toBe(true)
    expect(isPaintableThemeGradientValue('conic-gradient(at left 25%, #000, #fff)')).toBe(true)
    expect(isPaintableThemeGradientValue('conic-gradient(#000, #fff)')).toBe(true)
  })

  it('rejects unsupported gradient functions, multiple backgrounds, and unsafe CSS functions', () => {
    expect(isPaintableThemeGradientValue('repeating-linear-gradient(90deg, #000, #fff)')).toBe(
      false
    )
    expect(isPaintableThemeGradientValue('repeating-conic-gradient(#000, #fff)')).toBe(false)
    expect(isPaintableThemeGradientValue('radial-gradient(circle, #000, #fff)')).toBe(false)
    expect(
      isPaintableThemeGradientValue('linear-gradient(#000, #fff), linear-gradient(#111, #222)')
    ).toBe(false)
    expect(
      isPaintableThemeGradientValue('linear-gradient(#000, url(https://example.com/a.png))')
    ).toBe(false)
    expect(isPaintableThemeGradientValue('linear-gradient(var(--accent), #fff)')).toBe(false)
    expect(isPaintableThemeGradientValue('linear-gradient(calc(90deg + 10deg), #000, #fff)')).toBe(
      false
    )
    expect(
      isPaintableThemeGradientValue('linear-gradient(env(safe-area-inset-top), #000, #fff)')
    ).toBe(false)
    expect(isPaintableThemeGradientValue('linear-gradient(attr(data-color), #fff)')).toBe(false)
    expect(isPaintableThemeGradientValue('linear-gradient(light-dark(#000, #fff), #fff)')).toBe(
      false
    )
    expect(isPaintableThemeGradientValue('linear-gradient(currentColor, #fff)')).toBe(false)
    expect(isPaintableThemeGradientValue('linear-gradient(CanvasText, #fff)')).toBe(false)
    expect(hasThemeGradientValueSyntax('linear-gradient(var(--accent), #fff)')).toBe(false)
    expect(
      hasThemeGradientValueSyntax('linear-gradient(#000, #fff), linear-gradient(#111, #222)')
    ).toBe(false)
  })

  it('rejects invalid directions, positions, stop counts, non-percent units, comments, escapes, and oversized values', () => {
    expect(isPaintableThemeGradientValue('linear-gradient(to top bottom, #000, #fff)')).toBe(false)
    expect(isPaintableThemeGradientValue('linear-gradient(to left right, #000, #fff)')).toBe(false)
    expect(isPaintableThemeGradientValue('linear-gradient(to top top, #000, #fff)')).toBe(false)
    expect(isPaintableThemeGradientValue('conic-gradient(at top bottom, #000, #fff)')).toBe(false)
    expect(isPaintableThemeGradientValue('conic-gradient(at top 50%, #000, #fff)')).toBe(false)
    expect(isPaintableThemeGradientValue('conic-gradient(at 150% 50%, #000, #fff)')).toBe(false)
    expect(isPaintableThemeGradientValue('conic-gradient(at 10px 20px, #000, #fff)')).toBe(false)

    // 1 stop and 9 stops
    expect(isPaintableThemeGradientValue('linear-gradient(#000)')).toBe(false)
    expect(isPaintableThemeGradientValue('linear-gradient(90deg, #000)')).toBe(false)
    expect(
      isPaintableThemeGradientValue(
        'linear-gradient(#111, #222, #333, #444, #555, #666, #777, #888, #999)'
      )
    ).toBe(false)
    // 8 stops (boundary accepted)
    expect(
      isPaintableThemeGradientValue(
        'linear-gradient(#111, #222, #333, #444, #555, #666, #777, #888)'
      )
    ).toBe(true)

    // Bare color hint and non-percentage stop units
    expect(isPaintableThemeGradientValue('linear-gradient(#000, 40%, #fff)')).toBe(false)
    expect(isPaintableThemeGradientValue('linear-gradient(#000 10px, #fff 20px)')).toBe(false)
    expect(isPaintableThemeGradientValue('linear-gradient(#000 1em, #fff 2em)')).toBe(false)
    expect(isPaintableThemeGradientValue('linear-gradient(#000 -5%, #fff 100%)')).toBe(false)
    expect(isPaintableThemeGradientValue('linear-gradient(#000 0%, #fff 105%)')).toBe(false)

    // Comments, backslash escapes, and >512 length
    expect(isPaintableThemeGradientValue('linear-gradient(/* x */ #000, #fff)')).toBe(false)
    expect(isPaintableThemeGradientValue('linear-gradient(\\66\\66\\66, #fff)')).toBe(false)
    const oversized = `linear-gradient(90deg, ${' '.repeat(480)}#000, #fff)`
    expect(oversized.length).toBeGreaterThan(512)
    expect(isPaintableThemeGradientValue(oversized)).toBe(false)
    expect(hasThemeGradientValueSyntax(oversized)).toBe(false)
  })

  it('validates composer gradient tokens in strict theme artifacts and rejects unpaintable gradients', () => {
    const validRaw = JSON.stringify({
      schemaVersion: 1,
      base: 'dark',
      tokens: {
        '--background': '#0E0E11',
        '--foreground': '#F4F4F6',
        '--chat-composer': 'rgba(19, 19, 24, 0.82)',
        '--chat-composer-border': 'rgba(255, 255, 255, 0.10)',
        '--chat-composer-border-gradient':
          'linear-gradient(120deg, rgba(255, 255, 255, 0.32) 0%, #4285F4 50%, transparent 100%)',
        '--chat-composer-focus-border-gradient':
          'linear-gradient(120deg, #4285F4 0%, #9B72CB 50%, #FBBC04 100%)'
      }
    })
    const parsed = parsePluginAppThemeArtifact(validRaw, 'strict')
    expect(parsed.tokens['--chat-composer']).toBe('rgba(19, 19, 24, 0.82)')
    expect(parsed.tokens['--chat-composer-border-gradient']).toContain('linear-gradient(120deg')

    const invalidStrictRaw = JSON.stringify({
      schemaVersion: 1,
      base: 'dark',
      tokens: {
        '--background': '#0E0E11',
        '--foreground': '#F4F4F6',
        '--chat-composer-border-gradient': 'linear-gradient(currentColor, #fff)'
      }
    })
    expect(() => parsePluginAppThemeArtifact(invalidStrictRaw, 'strict')).toThrow(
      /linear-gradient\(\) or conic-gradient\(\)/
    )
    // Tolerant loading drops the unpaintable gradient token while keeping the rest of the theme.
    const tolerantUnpaintable = parsePluginAppThemeArtifact(invalidStrictRaw, 'tolerant')
    expect(tolerantUnpaintable.tokens['--background']).toBe('#0E0E11')
    expect(tolerantUnpaintable.tokens['--chat-composer-border-gradient']).toBeUndefined()
  })

  it('drops syntactically invalid and non-string gradient tokens in tolerant mode while rejecting them in strict mode', () => {
    const rawWithVarGradient = JSON.stringify({
      schemaVersion: 1,
      base: 'dark',
      tokens: {
        '--background': '#0E0E11',
        '--foreground': '#F4F4F6',
        '--chat-composer': 'rgba(19, 19, 24, 0.82)',
        '--chat-composer-border-gradient': 'linear-gradient(var(--accent), #fff)',
        '--chat-composer-focus-border-gradient': 123
      }
    })

    const tolerant = parsePluginAppThemeArtifact(rawWithVarGradient, 'tolerant')
    expect(tolerant.tokens['--background']).toBe('#0E0E11')
    expect(tolerant.tokens['--foreground']).toBe('#F4F4F6')
    expect(tolerant.tokens['--chat-composer']).toBe('rgba(19, 19, 24, 0.82)')
    expect('--chat-composer-border-gradient' in tolerant.tokens).toBe(false)
    expect('--chat-composer-focus-border-gradient' in tolerant.tokens).toBe(false)

    expect(() => parsePluginAppThemeArtifact(rawWithVarGradient, 'strict')).toThrow()

    const rawOnlyVarGradient = JSON.stringify({
      schemaVersion: 1,
      base: 'dark',
      tokens: {
        '--background': '#0E0E11',
        '--foreground': '#F4F4F6',
        '--chat-composer-border-gradient': 'linear-gradient(var(--accent), #fff)'
      }
    })
    expect(() => parsePluginAppThemeArtifact(rawOnlyVarGradient, 'strict')).toThrow(
      /must be a gradient value/
    )

    const rawMixedGradients = JSON.stringify({
      schemaVersion: 1,
      base: 'dark',
      tokens: {
        '--background': '#0E0E11',
        '--foreground': '#F4F4F6',
        '--chat-composer-border-gradient': 'linear-gradient(120deg, #4285F4 0%, #9B72CB 100%)',
        '--chat-composer-focus-border-gradient': 'linear-gradient(var(--accent), #fff)'
      }
    })
    const mixedTolerant = parsePluginAppThemeArtifact(rawMixedGradients, 'tolerant')
    expect(mixedTolerant.tokens['--chat-composer-border-gradient']).toBe(
      'linear-gradient(120deg, #4285F4 0%, #9B72CB 100%)'
    )
    expect('--chat-composer-focus-border-gradient' in mixedTolerant.tokens).toBe(false)
  })
})
