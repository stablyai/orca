import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { browserColorProbe } from '../color/browser-color-probe'
import { parsePluginAppThemeArtifact } from '../plugins/artifacts/plugin-theme-artifact'

// Why a stand-in browser: vitest has no CSS or OffscreenCanvas. This one accepts any value and
// paints one fixed pixel, so only the policy can make the real probe refuse a value.
class OnePixelCanvas {
  getContext(): unknown {
    return {
      fillStyle: '',
      clearRect: () => undefined,
      fillRect: () => undefined,
      getImageData: () => ({ data: [10, 20, 30, 255] })
    }
  }
}

const strictTheme = (background: string): string =>
  JSON.stringify({ base: 'dark', tokens: { '--background': background, '--foreground': '#fff' } })

// Bare words a manifest can carry; each resolves differently per color scheme or is unknown.
const REJECTED_WORDS = ['CanvasText', 'canvas', ' Field ', 'WindowText', 'AccentColor', 'nocolor']
// Shaped like colors but not one color; previews would paint them instead of the fallback.
const MALFORMED_VALUES = ['rgb()', 'srgb', 'shorter', 'none', 'red blue', 'rgb(red)', 'color(srgb)']
const REJECTED_VALUES = [
  ...REJECTED_WORDS,
  'currentColor',
  'inherit',
  'REVERT-LAYER',
  '-webkit-link',
  'light-dark(#fff, #000)',
  'color-mix(in srgb, #fff 8%, canvastext)',
  'color-mix(in srgb, color-mix(in srgb, red 50%, Canvas) 50%, #000)',
  'oklch(from canvas l c h)',
  'rgb(from red r g b)',
  'canv\\61s',
  '#fff/*x*/',
  'blacK',
  'var(--background)',
  'calc(1px)',
  'rgb(1px 2 3)',
  'rgb(1 2 3))',
  '#ff',
  ...MALFORMED_VALUES,
  'color-mix(in srgb)',
  ', #fff'
]
const ACCEPTED_MANIFEST_VALUES = [
  '#0A0A0A',
  'RebeccaPurple',
  'oklch(0.5 0.1 120deg)',
  'rgb(10 20 30 / 50%)',
  'lab(50 20 -30)'
]
const ACCEPTED_VALUES = [
  ...ACCEPTED_MANIFEST_VALUES,
  'transparent',
  'rgb(1e2, 20, 30)',
  'color(display-p3 1 0.5 0)',
  'rgb(none none none)',
  'color-mix(in srgb, red, blue)',
  'color-mix(in oklab, #fff 8%, #000)',
  'color-mix(in oklch longer hue, color-mix(in srgb, red 50%, #00f) 50%, white)'
]

describe('theme color values that change with the color scheme', () => {
  beforeAll(() => {
    vi.stubGlobal('CSS', { supports: () => true })
    vi.stubGlobal('OffscreenCanvas', OnePixelCanvas)
  })
  afterAll(() => {
    vi.unstubAllGlobals()
  })

  it('are refused by strict theme validation', () => {
    for (const value of [...REJECTED_WORDS, ...MALFORMED_VALUES]) {
      expect(() => parsePluginAppThemeArtifact(strictTheme(value), 'strict'), value).toThrow()
    }
    for (const value of ACCEPTED_MANIFEST_VALUES) {
      expect(parsePluginAppThemeArtifact(strictTheme(value), 'strict').tokens['--background']).toBe(
        value
      )
    }
  })

  it('are never resolved by the color probe that gates painting', () => {
    for (const value of REJECTED_VALUES) {
      expect(browserColorProbe(value), value).toBeNull()
    }
    for (const value of ACCEPTED_VALUES) {
      expect(browserColorProbe(value), value).toEqual([10, 20, 30, 1])
    }
  })
})
